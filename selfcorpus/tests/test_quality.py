import pytest

from corpus.normalization.quality import QualityFailed, assess


def good_markdown():
    body = "\n\n".join(["Some substantive paragraph with real science content." * 20] * 6)
    return "# Title\n\n" + body + "\n\n## Methods\n\n## Results\n\n## Discussion\n\n" + "\n".join(f"{i}. ref {i}" for i in range(1, 8))


def test_structured_article_scores_high():
    quality = assess(good_markdown(), format="jats", title="Title", doi="10.1/x")
    assert quality.score >= 70 and quality.structure == "strong"


def test_short_body_is_rejected():
    with pytest.raises(QualityFailed):
        assess("# T\n\ntiny", format="jats")


def test_web_noise_is_rejected():
    noise = "# T\n\n" + ("please sign in and accept cookies; subscribe; privacy policy " * 20)
    with pytest.raises(QualityFailed):
        assess(noise, format="html")