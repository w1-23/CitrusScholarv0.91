# Desktop research runtime

CitrusScholar creates a Conda environment named `CitrusScholar_env` under `<userDataDir>/runtime/CitrusScholar_env`. The package cache for setup goes under `<userDataDir>/runtime/conda-pkgs`. Python and R packages are installed only into the app's environment, from conda-forge. This does not modify Conda's base environment or the operating system's shell configuration.

The environment includes Python 3.11, NumPy, pandas, SciPy, Matplotlib, seaborn, statsmodels, scikit-learn, openpyxl, Pillow, DuckDB, Pandera, R, Rscript, and ggplot2. A readiness check imports the Python packages, renders an in-memory Matplotlib figure, and runs both R and Rscript, including loading ggplot2.

## If the app cannot find Conda

1. If Conda is already installed, select its installation directory in the app. You can also select `bin/conda` on Linux or macOS, or `Scripts/conda.exe` on Windows. The app checks the selected installation with `conda info --json`.
2. If Conda is not installed, use the [official Miniforge download page](https://conda-forge.org/download/) and follow the instructions for your system. Use a per-user installation. Decline shell initialization on Linux or macOS. On Windows leave the option to add Miniforge to `PATH` unchecked. No global `PATH` change is needed.
3. Return to CitrusScholar, select that installation if it was not found automatically, and approve creation of the research environment. A new installation needs network access to the conda-forge channel and space for the environment and its package cache.

CitrusScholar does not download or execute a Conda installer. If package installation fails, the app can retry. It does not overwrite an unrelated, nonempty directory at the target path.

## Developer integration

`checkRuntime({userDataDir, condaPath})` checks readiness without installing Conda or packages. Call `prepareRuntime({userDataDir, condaPath, onProgress})` only after the user approves creating or repairing the research environment. Without Conda, both functions return `conda-missing` with the official `installerUrl`. An invalid selected path returns an error and does not fall back to another installation.

After obtaining `ready`, call `applyRuntimeEnvironment(status)` before starting research subprocesses. It puts the environment's binaries first in the current process's `PATH` and exposes `CITRUS_RUNTIME_PREFIX`, `CITRUS_PYTHON`, `CITRUS_R` and `CITRUS_RSCRIPT` to its children. It does not run `conda activate` or `conda init`. Copies of the environment already given to running subprocesses cannot be updated this way.

From `apps/desktop` with Node.js 24 or newer, run `node --test tests/runtime.test.mjs` to exercise discovery, setup, repair, and process-only activation with a fake Conda executable. The fixtures use a POSIX shell and skip on Windows.
