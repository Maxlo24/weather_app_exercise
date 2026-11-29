from datetime import UTC, datetime

import pytest

from home_agent.weather import format_weather_answer, local_date, normalize_weather, resolve_date
from weather_fixtures import NOW, PARIS, raw_weather


def test_location_calendar_handles_utc_midnight_year_rollover_and_dst():
    december = datetime(2026, 12, 31, 23, 30, tzinfo=UTC)
    assert local_date(december, "Asia/Tokyo") == "2027-01-01"
    assert resolve_date({"relative": 1}, december, "America/New_York") == "2027-01-01"
    dst = datetime(2026, 3, 8, 6, 30, tzinfo=UTC)
    assert resolve_date({"relative": 1}, dst, "America/New_York") == "2026-03-09"


@pytest.mark.parametrize("requested", ["2026-02-30", "2026-1-02", "20260102"])
def test_invalid_absolute_dates_are_rejected(requested):
    with pytest.raises(ValueError, match="valid calendar date"):
        resolve_date({"absolute": requested}, NOW, "Europe/Paris")


@pytest.mark.parametrize("requested", [True, 1.5, 3661])
def test_invalid_relative_dates_are_rejected(requested):
    with pytest.raises(ValueError, match="valid relative date"):
        resolve_date({"relative": requested}, NOW, "Europe/Paris")


def test_normalization_preserves_true_zero_separately_from_missing_precipitation():
    result = normalize_weather(raw_weather(), PARIS, "metric", {"relative": 1}, NOW)
    assert result["requestedDate"] == "2026-11-30"
    assert result["current"]["precipitation"] == 0
    assert (result["days"][0]["rainProbability"], result["days"][0]["precipitation"]) == (0, 0)
    assert (result["days"][2]["rainProbability"], result["days"][2]["precipitation"]) == (None, None)
    assert result["retrievedAt"] == "2026-11-29T09:15:00.000Z"
    answer = format_weather_answer(result, "rain")
    assert "2026-11-30" in answer
    assert "80% precipitation probability" in answer
    assert "2.4 mm total precipitation" in answer
    assert "Source: Open-Meteo · Retrieved 2026-11-29 09:15:00 UTC" in answer


@pytest.mark.parametrize(
    ("requested", "message"),
    [
        ({"absolute": "2027-01-01"}, "outside.*2026-11-29 to 2026-12-01"),
        ({"relative": -1}, "Historical weather.*2026-11-29 to 2026-12-01"),
    ],
)
def test_rejected_requests_report_the_available_forecast_range(requested, message):
    with pytest.raises(ValueError, match=message):
        normalize_weather(raw_weather(), PARIS, "metric", requested, NOW)


@pytest.mark.parametrize(
    ("section", "field", "value", "message"),
    [
        ("current", "temperature_2m", None, "invalid weather data"),
        ("current", "temperature_2m", "8.5", "invalid weather data"),
        ("current", "temperature_2m", float("inf"), "invalid weather data"),
        ("current", "time", "2026-13-35T99:99", "invalid weather data"),
        ("current", "time", "2026-02-30T10:00", "invalid weather data"),
        ("current", "time", "2026-11-29T24:01", "invalid weather data"),
        ("current_units", "wind_speed_10m", "mph", "inconsistent units"),
        ("daily_units", "precipitation_sum", None, "invalid weather data"),
        ("daily", "temperature_2m_min", [4, 5], "malformed forecast arrays"),
        ("daily", "time", ["2026-11-29", "2026-11-29", "2026-12-01"], "invalid forecast dates"),
        ("daily", "time", ["2026-11-29", "2026-11-30", "2026-12-32"], "invalid forecast dates"),
        ("daily", "precipitation_probability_max", [0, 101, None], "invalid weather data"),
    ],
)
def test_malformed_upstream_weather_is_rejected(section, field, value, message):
    raw = raw_weather()
    raw[section][field] = value
    with pytest.raises(ValueError, match=message):
        normalize_weather(raw, PARIS, "metric", {"relative": 0}, NOW)


def test_unknown_location_timezone_is_rejected_as_invalid_upstream_data():
    raw = raw_weather()
    raw["timezone"] = "Invalid/Timezone"
    with pytest.raises(ValueError, match="invalid.*timezone"):
        normalize_weather(raw, PARIS, "metric", {"relative": 0}, NOW)


def test_imperial_units_are_used_in_the_current_answer():
    result = normalize_weather(raw_weather("imperial"), PARIS, "imperial", {"relative": 0}, NOW)
    assert result["units"] == {"temperature": "°F", "wind": "mph", "precipitation": "inch"}
    assert "47.3 °F" in format_weather_answer(result, "current")
    assert PARIS["label"] in format_weather_answer(result, "current")


def test_format_distinguishes_zero_rain_from_unavailable_forecast():
    today = normalize_weather(raw_weather(), PARIS, "metric", {"relative": 0}, NOW)
    assert "0% precipitation probability; 0 mm total precipitation" in format_weather_answer(today, "rain")
    later = normalize_weather(raw_weather(), PARIS, "metric", {"relative": 2}, NOW)
    assert "Rain forecast information is unavailable" in format_weather_answer(later, "rain")


def test_negative_zero_probability_is_rendered_as_zero():
    raw = raw_weather()
    raw["daily"]["precipitation_probability_max"][0] = -0.0
    result = normalize_weather(raw, PARIS, "metric", {"relative": 0}, NOW)
    assert "-0%" not in format_weather_answer(result, "rain")
