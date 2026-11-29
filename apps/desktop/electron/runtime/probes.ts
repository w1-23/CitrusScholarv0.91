import { readdir } from "node:fs/promises";
import path from "node:path";
import { WINDOWS, cleanEnvironment, firstExecutable, fromPath, prependPath, run } from "./process.js";

export const PYTHON_PACKAGES = [
  "numpy==2.4.4", "pandas==2.3.3", "scipy==1.17.1", "matplotlib==3.10.9", "seaborn==0.13.2", "statsmodels==0.14.6",
  "scikit-learn==1.8.0", "openpyxl==3.1.5", "Pillow==12.2.0", "duckdb==1.4.4", "pandera==0.31.1", "PyMuPDF==1.27.2.3",
  "h5py==3.16.0", "biopython==1.88", "tifffile==2025.5.10",
];
const PYTHON_SMOKE_TEST = [
  "import os, sys, tempfile",
  "from io import BytesIO",
  "assert os.path.normcase(os.path.realpath(sys.prefix)) == os.path.normcase(os.path.realpath(sys.argv[1]))",
  "with tempfile.TemporaryDirectory() as cache:",
  "    os.environ['MPLCONFIGDIR'] = cache",
  "    import numpy,pandas,scipy,seaborn,statsmodels,sklearn,openpyxl,PIL,duckdb,pandera,pymupdf,h5py,tifffile",
  "    from Bio import SeqIO",
  "    with h5py.File(BytesIO(), 'w') as hdf:",
  "        assert hdf.create_dataset('sample', data=[42])[0] == 42",
  "    image = BytesIO()",
  "    tifffile.imwrite(image, numpy.zeros((3, 3), dtype=numpy.uint8))",
  "    image.seek(0)",
  "    assert tifffile.imread(image).shape == (3, 3)",
  "    sheet = openpyxl.Workbook()",
  "    sheet.active['A1'] = 3",
  "    sample = BytesIO()",
  "    sheet.save(sample)",
  "    sample.seek(0)",
  "    assert pandas.read_excel(sample, header=None).iloc[0, 0] == 3",
  "    with pymupdf.open() as doc:",
  "        doc.new_page()",
  "        assert doc.tobytes().startswith(b'%PDF')",
  "    from matplotlib import pyplot as plt",
  "    plt.plot([0, 1])",
  "    plt.savefig(BytesIO(), format='png')",
  "    plt.close()",
].join("\n");

export interface PythonCapability { python: string; prefix: string; provider: "conda" | "venv"; }
export interface RCapability { r: string; rscript: string; rDirs: string[]; rProvider: "conda" | "system" | "micromamba"; }

export function condaBinDirs(prefix: string): string[] {
  if (!WINDOWS) return [path.join(prefix, "bin")];
  return ["", "Library/mingw-w64/bin", "Library/usr/bin", "Library/bin", "Scripts", "bin",
    "Lib/R/bin", "Lib/R/bin/x64", "Library/lib/R/bin", "Library/lib/R/bin/x64"].map((dir) => path.join(prefix, dir));
}

export function venvBin(prefix: string): string { return path.join(prefix, WINDOWS ? "Scripts" : "bin"); }
export function pythonDirs(prefix: string, provider: PythonCapability["provider"]): string[] {
  return provider === "conda" ? condaBinDirs(prefix) : [venvBin(prefix)];
}

function executableIn(dirs: string[], name: string) {
  return firstExecutable(dirs.map((dir) => path.join(dir, WINDOWS ? `${name}.exe` : name)));
}

export async function probePython(prefix: string, provider: PythonCapability["provider"], signal?: AbortSignal): Promise<PythonCapability | undefined> {
  const dirs = pythonDirs(prefix, provider);
  const python = await executableIn(dirs, "python");
  if (!python) return;
  try {
    await run(python, ["-I", "-B", "-c", PYTHON_SMOKE_TEST, prefix], 45_000,
      { ...prependPath(dirs, cleanEnvironment(process.env)), MPLBACKEND: "Agg" }, signal);
    return { python, prefix, provider };
  } catch { return undefined; }
}

async function probeRDirs(dirs: string[], rProvider: RCapability["rProvider"]): Promise<RCapability | undefined> {
  const [r, rscript] = await Promise.all([executableIn(dirs, "R"), executableIn(dirs, "Rscript")]);
  if (!r || !rscript) return;
  const env = prependPath(dirs, cleanEnvironment(process.env));
  if (rProvider !== "system") env.R_LIBS_USER = "NULL";
  try {
    await Promise.all([
      run(r, ["--version"], 15_000, env),
      run(rscript, ["--vanilla", "-e", "stopifnot(getRversion() >= '4.3', requireNamespace('ggplot2', quietly=TRUE))"], 30_000, env),
    ]);
    return { r, rscript, rDirs: dirs, rProvider };
  } catch { return undefined; }
}

export function probeManagedR(prefix: string, provider: "conda" | "micromamba") {
  return probeRDirs(condaBinDirs(prefix), provider);
}

export async function probeR(condaPrefixes: string[] = []): Promise<RCapability | undefined> {
  for (const prefix of condaPrefixes) {
    const managed = await probeManagedR(prefix, "conda");
    if (managed) return managed;
  }
  const windowsDirs: string[] = [];
  if (WINDOWS) for (const root of [process.env.ProgramFiles, process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "Programs")]) {
    if (!root || !path.isAbsolute(root)) continue;
    const directory = path.join(root, "R");
    const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
    for (const entry of entries.sort((a, b) => b.name.localeCompare(a.name, undefined, { numeric: true }))) {
      if (entry.isDirectory() && /^R-\d+\.\d+\.\d+$/.test(entry.name)) windowsDirs.push(path.join(directory, entry.name, "bin"));
    }
  }
  const platformPaths = process.platform === "darwin" ? ["/Library/Frameworks/R.framework/Resources/bin", "/opt/homebrew/bin", "/usr/local/bin"]
    : WINDOWS ? windowsDirs : ["/usr/bin", "/usr/local/bin"];
  const dirs = new Set([...fromPath(["Rscript"]).map((name) => path.dirname(name)), ...platformPaths]);
  // A system R may legitimately use packages installed in the account's default R library.
  for (const dir of dirs) {
    const found = await probeRDirs([dir], "system");
    if (found) return found;
  }
}

export async function findSystemPython(): Promise<string | undefined> {
  const names = ["python3.11", "python3.12", "python3.13", "python3.14", "python3", "python"];
  const platformPaths = process.platform === "darwin" ? ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"]
    : WINDOWS ? [
      ...[process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "Programs", "Python"), process.env.ProgramFiles]
        .filter((dir): dir is string => !!dir).flatMap((dir) => ["Python311", "Python312", "Python313", "Python314"].map((name) => path.join(dir, name))),
    ] : ["/usr/bin", "/usr/local/bin"];
  for (const candidate of new Set([...fromPath(names), ...platformPaths.flatMap((dir) =>
    (WINDOWS ? ["python.exe"] : names).map((name) => path.join(dir, name)))])) {
    if (WINDOWS && /[\\/]windowsapps[\\/]/i.test(candidate)) continue;
    if (!(await firstExecutable([candidate]))) continue;
    const script = "import ensurepip, sys, venv; assert (3, 11) <= sys.version_info[:2] <= (3, 14) and sys.prefix == sys.base_prefix; print(sys.executable)";
    try {
      // Store aliases and active virtual environments are not suitable base installations.
      const info = (await run(candidate, ["-I", "-B", "-c", script], 4_000, cleanEnvironment(process.env))).trim();
      if (path.isAbsolute(info)) return info;
    } catch { /* Try the next installation. */ }
  }
}

