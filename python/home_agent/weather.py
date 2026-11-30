"""Validate and format Open-Meteo weather for the requested local date."""

from __future__ import annotations

import re
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal, ROUND_HALF_UP
from typing import Annotated, Any, Literal
from uuid import uuid4
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, FiniteFloat, ValidationError, field_validator

_DATE = re.compile(r"\d{4}-\d{2}-\d{2}", re.ASCII)
_TIMESTAMP = re.compile(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?", re.ASCII)
_UNIT_LABELS = {"metric": ("°C", "km/h", "mm"), "imperial": ("°F", "mph", "inch")}


def iso_utc(value: datetime) -> str:
    """Format an instant as UTC ISO 8601 with millisecond precision."""
    return value.astimezone(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def local_date(now: datetime, timezone: str) -> str:
    """Return the instant's calendar date in the requested timezone."""
    return now.astimezone(ZoneInfo(timezone)).date().isoformat()


def _calendar_date(value: str) -> date:
    """Parse a valid YYYY-MM-DD date or raise a user-facing error."""
    if not isinstance(value, str) or not _DATE.fullmatch(value):
        raise ValueError("Please use a valid calendar date (YYYY-MM-DD).")
    try:
        return date.fromisoformat(value)
    except ValueError:
        raise ValueError("Please use a valid calendar date (YYYY-MM-DD).") from None


def resolve_date(request: dict[str, Any], now: datetime, timezone: str) -> str:
    """Resolve an absolute date or day offset in the location's calendar."""
    if request.keys() == {"absolute"}:
        return _calendar_date(request["absolute"]).isoformat()
    relative = request.get("relative")
    if (
        request.keys() != {"relative"}
        or type(relative) not in (int, float)
        or not -3660 <= relative <= 3660
        or int(relative) != relative
    ):
        raise ValueError("Please use a valid relative date.")
    return (now.astimezone(ZoneInfo(timezone)).date() + timedelta(days=int(relative))).isoformat()


def _validate_timestamp(value: str) -> str:
    """Validate a timezone-free local timestamp from the weather API."""
    if not _TIMESTAMP.fullmatch(value):
        raise ValueError("Expected local date and time.")
    datetime.fromisoformat(value)
    return value


class _RawModel(BaseModel):
    """Shared strict validation rules for raw Open-Meteo response fields."""

    model_config = ConfigDict(strict=True)


_Timestamp = Annotated[str, AfterValidator(_validate_timestamp)]
_RainProbability = Annotated[FiniteFloat, Field(ge=0, le=100)]
_Precipitation = Annotated[FiniteFloat, Field(ge=0)]


class _RawCurrent(_RawModel):
    """Expected Open-Meteo current-condition measurements and valid time."""

    time: _Timestamp
    temperature_2m: FiniteFloat
    apparent_temperature: FiniteFloat | None = None
    relative_humidity_2m: FiniteFloat | None = None
    weather_code: FiniteFloat | None = None
    wind_speed_10m: FiniteFloat | None = None
    precipitation: FiniteFloat | None = None


class _RawCurrentUnits(_RawModel):
    """Unit labels required for current weather measurements."""

    temperature_2m: Literal["°C", "°F"]
    wind_speed_10m: Literal["km/h", "mph"]
    precipitation: Literal["mm", "inch"]


class _RawDaily(_RawModel):
    """Expected daily forecast columns, preserving missing measurements."""

    time: Annotated[list[str], Field(min_length=1, max_length=16)]
    temperature_2m_min: list[FiniteFloat | None]
    temperature_2m_max: list[FiniteFloat | None]
    weather_code: list[FiniteFloat | None] | None = None
    precipitation_probability_max: list[_RainProbability | None] | None = None
    precipitation_sum: list[_Precipitation | None] | None = None
    sunrise: list[_Timestamp | None] | None = None
    sunset: list[_Timestamp | None] | None = None

    @field_validator("weather_code", "precipitation_probability_max", "precipitation_sum", "sunrise", "sunset")
    @classmethod
    def _array_if_present(cls, values: list[Any] | None) -> list[Any]:
        """Reject explicit null for an optional forecast array."""
        if values is None:
            raise ValueError("Expected a forecast array.")
        return values


class _RawDailyUnits(_RawModel):
    """Unit labels supplied for daily temperature and precipitation values."""

    temperature_2m_min: str
    temperature_2m_max: str
    precipitation_sum: str = ""


class _RawWeather(_RawModel):
    """Expected Open-Meteo response structure before normalization."""

    timezone: Annotated[str, Field(min_length=1)]
    current: _RawCurrent
    current_units: _RawCurrentUnits
    daily: _RawDaily
    daily_units: _RawDailyUnits


def normalize_weather(
    raw: object, location: dict[str, Any], units: str, date_request: dict[str, Any], now: datetime
) -> dict[str, Any]:
    """Validate weather, units, and date coverage before building the UI result."""
    try:
        data = _RawWeather.model_validate(raw)
    except ValidationError:
        raise ValueError(
            "Open-Meteo returned invalid weather data; current conditions or forecasts are unavailable. Please retry."
        ) from None
    try:
        today = local_date(now, data.timezone)
    except (ValueError, ZoneInfoNotFoundError):
        raise ValueError("Open-Meteo returned an invalid forecast timezone. Please retry.") from None

    if units not in _UNIT_LABELS:
        raise ValueError("Choose metric or imperial units.")
    temperature, wind, precipitation = _UNIT_LABELS[units]
    if (
        data.current_units.temperature_2m != temperature
        or data.current_units.wind_speed_10m != wind
        or data.current_units.precipitation != precipitation
        or data.daily_units.temperature_2m_min != temperature
        or data.daily_units.temperature_2m_max != temperature
        or data.daily_units.precipitation_sum not in ("", precipitation)
    ):
        raise ValueError("Open-Meteo returned invalid or inconsistent units. Please retry.")

    daily = data.daily
    dates = daily.time
    if any(len(column) != len(dates) for column in daily.model_dump(exclude_none=True).values()):
        raise ValueError("Open-Meteo returned malformed forecast arrays. Please retry.")
    try:
        calendar_days = [_calendar_date(value) for value in dates]
    except ValueError:
        raise ValueError("Open-Meteo returned invalid forecast dates.") from None
    if any(day >= next_day for day, next_day in zip(calendar_days, calendar_days[1:])):
        raise ValueError("Open-Meteo returned invalid forecast dates.")

    requested = resolve_date(date_request, now, data.timezone)
    available = f"{dates[0]} to {dates[-1]} ({data.timezone})."
    if requested < today:
        raise ValueError(f"Historical weather is not supported. Available forecasts: {available}")
    if requested not in dates:
        raise ValueError(f"That date is outside the available forecast range: {available}")

    current = data.current
    forecast_fields = {
        "low": daily.temperature_2m_min,
        "high": daily.temperature_2m_max,
        "code": daily.weather_code,
        "rainProbability": daily.precipitation_probability_max,
        "precipitation": daily.precipitation_sum,
        "sunrise": daily.sunrise,
        "sunset": daily.sunset,
    }
    return {
        "id": str(uuid4()),
        "location": location.copy(),
        "timezone": data.timezone,
        "requestedDate": requested,
        "retrievedAt": iso_utc(now),
        "source": "Open-Meteo",
        "unitSystem": units,
        "units": {"temperature": temperature, "wind": wind, "precipitation": precipitation},
        "current": {
            "time": current.time,
            "temperature": current.temperature_2m,
            "feelsLike": current.apparent_temperature,
            "humidity": current.relative_humidity_2m,
            "wind": current.wind_speed_10m,
            "precipitation": current.precipitation,
            "code": current.weather_code,
        },
        "days": [
            {
                "date": value,
                **{field: column[index] if column is not None else None for field, column in forecast_fields.items()},
            }
            for index, value in enumerate(dates)
        ],
    }


def conditions(code: float | None) -> str:
    """Translate a WMO weather code into a display label."""
    if code is None:
        return "Conditions unavailable"
    if code in (0, 1, 2, 3):
        return ("Clear sky", "Mainly clear", "Partly cloudy", "Overcast")[int(code)]
    if code in (45, 48):
        return "Fog"
    if 51 <= code <= 57:
        return "Drizzle"
    if 61 <= code <= 67 or 80 <= code <= 82:
        return "Rain"
    if 71 <= code <= 77 or code in (85, 86):
        return "Snow"
    if 95 <= code <= 99:
        return "Thunderstorms"
    return "Conditions unavailable"


def _number_text(value: float) -> str:
    """Format a number without a redundant decimal suffix or signed zero."""
    return "0" if value == 0 else str(value).removesuffix(".0")


def _value_with_unit(value: float | None, unit: str) -> str:
    """Render a measured value with its unit, preserving unavailable data."""
    if value is None:
        return "Unavailable"
    if abs(value) >= 1e21:
        return f"{value} {unit}"
    rounded = float(Decimal(value).quantize(Decimal("0.1"), rounding=ROUND_HALF_UP))
    return f"{_number_text(rounded)} {unit}"


def format_weather_answer(result: dict[str, Any], intent: str) -> str:
    """Build a factual current, forecast, or rain answer from validated weather."""
    label = result["location"]["label"]
    requested = result["requestedDate"]
    timezone = result["timezone"]
    current = result["current"]
    units = result["units"]
    if intent == "current":
        temperature = _value_with_unit(current["temperature"], units["temperature"])
        feels_like = current["feelsLike"]
        perceived = f", feeling like {_value_with_unit(feels_like, units['temperature'])}" if feels_like is not None else ""
        time = current["time"].replace("T", " ")
        answer = (
            f"{label}\n\nIt’s {temperature}{perceived}. {conditions(current['code'])}. "
            f"Current conditions are model-derived estimates, valid at {time} ({timezone})."
        )
    else:
        day = next(day for day in result["days"] if day["date"] == requested)
        answer = f"{label} · {requested} ({timezone})\n\n"
        probability = day["rainProbability"]
        amount = day["precipitation"]
        if intent == "rain":
            rain = []
            if probability is not None:
                rain.append(f"{_number_text(probability)}% precipitation probability")
            if amount is not None:
                rain.append(f"{_value_with_unit(amount, units['precipitation'])} total precipitation")
            if rain:
                answer += f"Rain forecast: {'; '.join(rain)}. This is a forecast and may change."
            else:
                answer += (
                    "Rain forecast information is unavailable for this day; "
                    "precipitation probability and amount were not supplied."
                )
        else:
            low = _value_with_unit(day["low"], units["temperature"])
            high = _value_with_unit(day["high"], units["temperature"])
            answer += f"Forecast: {conditions(day['code'])}. Low {low}, high {high}."
            if probability is not None:
                answer += f" Precipitation probability: {_number_text(probability)}%."
            if amount is not None:
                answer += f" Total precipitation: {_value_with_unit(amount, units['precipitation'])}."
            answer += " Forecasts may change."
    retrieved = result["retrievedAt"].replace("T", " ").replace(".000Z", " UTC")
    return f"{answer}\n\nSource: Open-Meteo · Retrieved {retrieved}"
