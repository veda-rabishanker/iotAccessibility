"""Run: python -m pytest detector/ort_session_test.py"""

from ort_session import threads_per_session


def test_shares_the_cpu_between_three_models_and_the_rest(monkeypatch):
    monkeypatch.delenv("STRIDER_ORT_THREADS", raising=False)
    assert threads_per_session(24) == 6
    assert threads_per_session(8) == 2
    assert threads_per_session(2) == 1  # never zero
    assert threads_per_session(24, sessions=1) == 12  # --map-only: the mapping model alone
    assert threads_per_session(8, sessions=1) == 4


def test_env_override(monkeypatch):
    monkeypatch.setenv("STRIDER_ORT_THREADS", "3")
    assert threads_per_session(24) == 3
    monkeypatch.setenv("STRIDER_ORT_THREADS", "lots")
    assert threads_per_session(24) == 6
