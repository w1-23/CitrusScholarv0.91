from defusedxml.ElementTree import fromstring

from corpus.normalization.tei import to_markdown

TEI = """<TEI xmlns="http://www.tei-c.org/ns/1.0"><teiHeader><fileDesc><titleStmt>
<title type="main">Citrus effector study</title></titleStmt>
<sourceDesc><biblStruct><analytic><author><persName><forename>Jing</forename><surname>Zhang</surname></persName></author>
<title>Journal of Citrus</title></analytic></biblStruct></sourceDesc></fileDesc></teiHeader>
<text><body><div><head>Introduction</head><p>First paragraph about citrus canker.</p></div>
<div><head>Results</head><p>Second paragraph.</p><figure><label>Fig. 1</label><figDesc>Lesion size.</figDesc></figure></div>
</body><back><listBibl><biblStruct><title>Ref one</title></biblStruct></listBibl></back></text></TEI>"""


def test_tei_to_markdown_keeps_structure():
    markdown = to_markdown(fromstring(TEI.encode()))
    assert markdown.startswith("# Citrus effector study")
    assert "Jing Zhang" in markdown
    assert "## Introduction" in markdown and "First paragraph" in markdown
    assert "**Fig. 1** Lesion size." in markdown
    assert "## References" in markdown