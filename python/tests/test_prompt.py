from datetime import UTC, datetime

import pytest

from home_agent import prompt


def test_template_can_bind_units_with_langchain_and_preserve_literal_json():
    template = getattr(prompt, "SYSTEM_PROMPT_TEMPLATE", None)
    assert template is not None, "Expose the reusable LangChain system prompt template."

    imperial = template.partial(units="imperial", symbols="°F, mph, inch")
    rendered = imperial.format(
        utc="2026-11-29T01:05:00.000Z",
        zone_name="America/New_York",
        local_time="2026-11-28 20:05:00-05:00",
    )

    assert "Selected units: imperial (°F, mph, inch)." in rendered
    assert "Always pass selected units=imperial." in rendered
    assert "User timezone: America/New_York." in rendered
    assert "User local date/time: 2026-11-28 20:05:00-05:00." in rendered
    for status in ("needs_location", "needs_date", "unsupported"):
        assert '{"status":"' + status + '"}' in rendered


@pytest.mark.parametrize(
    ("instant", "units", "zone", "expected_local", "expected_units"),
    [
        (datetime(2026, 11, 29, 1, 5, tzinfo=UTC), "imperial", "America/New_York", "2026-11-28 20:05:00-05:00", "imperial (°F, mph, inch)"),
        (datetime(2026, 3, 29, 1, 30, tzinfo=UTC), "metric", "Europe/Paris", "2026-03-29 03:30:00+02:00", "metric (°C, km/h, mm)"),
    ],
)
def test_system_prompt_renders_current_context_without_template_placeholders(instant, units, zone, expected_local, expected_units):
    rendered = prompt.system_prompt(instant, units, zone)

    assert isinstance(rendered, str)
    assert f"User local date/time: {expected_local}." in rendered
    assert f"Selected units: {expected_units}." in rendered
    assert f"Always pass selected units={units}." in rendered
    assert "RESOLVED LOCATION timezone" in rendered
    assert "{utc}" not in rendered
    assert "{local_time}" not in rendered
