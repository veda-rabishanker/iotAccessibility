import io
import json
import urllib.error

import pytest

from supabase_client import RejectedSighting, SupabaseConfig, load_config, report_sighting, rpc_args

REPORT = {
    "kind": "pole", "label": "Pole", "location": {"lat": 30.28, "lng": -97.73}, "accuracyM": 7.5,
    "side": "left", "confidence": 0.62, "seenAt": "2026-12-01T18:00:00Z", "deviceId": "dev",
    "source": "camera",
}


def test_rpc_args_match_the_app_client():
    assert rpc_args(REPORT) == {
        "p_kind": "pole", "p_label": "Pole", "p_lat": 30.28, "p_lng": -97.73, "p_accuracy_m": 7.5,
        "p_confidence": 0.62, "p_seen_at": "2026-12-01T18:00:00Z", "p_device_id": "dev",
        "p_source": "camera", "p_side": "left", "p_place": None,
    }


def test_load_config_from_env_file_and_environment(tmp_path):
    env_file = tmp_path / ".env.local"
    env_file.write_text('# map\nEXPO_PUBLIC_SUPABASE_URL=https://x.supabase.co/\nEXPO_PUBLIC_SUPABASE_ANON_KEY="sb_publishable_abc"\n')
    assert load_config({}, env_file) == SupabaseConfig("https://x.supabase.co", "sb_publishable_abc")
    assert load_config({"SUPABASE_ANON_KEY": "sb_publishable_env"}, env_file).key == "sb_publishable_env"
    assert load_config({}, tmp_path / "missing") is None
    example = tmp_path / "example"
    example.write_text("EXPO_PUBLIC_SUPABASE_URL=https://your-project-ref.supabase.co\nEXPO_PUBLIC_SUPABASE_ANON_KEY=your-anon-key\n")
    assert load_config({}, example) is None


def test_load_config_refuses_the_secret_key(tmp_path):
    with pytest.raises(ValueError):
        load_config({"SUPABASE_URL": "https://x.supabase.co", "SUPABASE_ANON_KEY": "sb_secret_123"}, tmp_path / "none")


class FakeOpener:
    def __init__(self, status=200, body=b'{"obstacleId":"o1","merged":false}'):
        self.status, self.body, self.requests = status, body, []

    def open(self, request, timeout):
        self.requests.append(request)
        if self.status != 200:
            raise urllib.error.HTTPError(request.full_url, self.status, "err", {}, io.BytesIO(self.body))
        return io.BytesIO(self.body)


def test_report_sighting_posts_the_rpc_with_the_key():
    opener = FakeOpener()
    result = report_sighting(SupabaseConfig("https://x.supabase.co", "sb_publishable_abc"), REPORT, opener=opener)
    assert result == {"obstacleId": "o1", "merged": False}
    req = opener.requests[0]
    assert req.full_url == "https://x.supabase.co/rest/v1/rpc/report_sighting"
    assert req.get_header("Apikey") == "sb_publishable_abc"
    assert req.get_header("Authorization") is None  # only legacy JWT keys go there
    assert json.loads(req.data)["p_device_id"] == "dev"


def test_rejections_and_other_errors_are_told_apart():
    config = SupabaseConfig("https://x.supabase.co", "eyJlegacy")
    with pytest.raises(RejectedSighting) as caught:
        report_sighting(config, REPORT, opener=FakeOpener(400, b'{"message":"rejected: accuracy"}'))
    assert caught.value.reason == "accuracy"
    with pytest.raises(RuntimeError):
        report_sighting(config, REPORT, opener=FakeOpener(500, b"boom"))
