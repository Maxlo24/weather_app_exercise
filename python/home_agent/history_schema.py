"""Validate the version-1 history format used by the desktop application."""

from datetime import date, datetime
from typing import Annotated, Literal
from zoneinfo import ZoneInfo

from pydantic import BaseModel, ConfigDict, Field, FiniteFloat, field_validator, model_validator


class Record(BaseModel):
    """Shared configuration for strictly validated history records."""

    model_config = ConfigDict(strict=True)


class Location(Record):
    """Saved place identity, label, coordinates, and ranking metadata."""

    id: str
    name: str
    label: str
    latitude: Annotated[FiniteFloat, Field(ge=-90, le=90)]
    longitude: Annotated[FiniteFloat, Field(ge=-180, le=180)]
    country: str
    region: str
    importance: FiniteFloat


class Units(Record):
    """Supported temperature, wind, and precipitation unit labels."""

    temperature: Literal["°C", "°F"]
    wind: Literal["km/h", "mph"]
    precipitation: Literal["mm", "inch"]


def valid_date(value):
    """Require a valid calendar date in canonical YYYY-MM-DD form."""
    if date.fromisoformat(value).isoformat() != value:
        raise ValueError("Invalid calendar date")
    return value


def valid_local_time(value):
    """Require a local ISO timestamp without a timezone offset."""
    parsed = datetime.fromisoformat(value)
    if len(value) not in (16, 19) or parsed.tzinfo or "T" not in value:
        raise ValueError("Invalid local time")
    return value


def valid_instant(value):
    """Require a timestamp that includes timezone information."""
    if datetime.fromisoformat(value.replace("Z", "+00:00")).tzinfo is None:
        raise ValueError("Timestamp requires a timezone")
    return value


class Current(Record):
    """Validated current-weather measurements stored in history."""

    time: str
    temperature: FiniteFloat
    feelsLike: FiniteFloat | None
    humidity: FiniteFloat | None
    wind: FiniteFloat | None
    precipitation: FiniteFloat | None
    code: FiniteFloat | None
    _time = field_validator("time")(valid_local_time)


class Day(Record):
    """Validated daily forecast values and optional sunrise and sunset times."""

    date: str
    low: FiniteFloat | None
    high: FiniteFloat | None
    code: FiniteFloat | None
    rainProbability: FiniteFloat | None
    precipitation: FiniteFloat | None
    sunrise: str | None
    sunset: str | None
    _date = field_validator("date")(valid_date)

    @field_validator("sunrise", "sunset")
    @classmethod
    def time(cls, value):
        """Validate optional sunrise and sunset local timestamps."""
        return valid_local_time(value) if value is not None else None


class Weather(Record):
    """Validated weather snapshot associated with a conversation."""

    id: str
    location: Location
    timezone: str
    requestedDate: str
    retrievedAt: str
    source: Literal["Open-Meteo"]
    unitSystem: Literal["metric", "imperial"]
    units: Units
    current: Current
    days: list[Day] = Field(min_length=1, max_length=16)
    _date = field_validator("requestedDate")(valid_date)
    _retrieved = field_validator("retrievedAt")(valid_instant)

    @field_validator("timezone")
    @classmethod
    def zone(cls, value):
        """Require a recognized IANA timezone identifier."""
        try:
            ZoneInfo(value)
        except (ValueError, KeyError):
            raise ValueError("Invalid timezone") from None
        return value

    @model_validator(mode="after")
    def requested_day(self):
        """Ensure the saved forecast contains the requested calendar day."""
        if not any(day.date == self.requestedDate for day in self.days):
            raise ValueError("Missing requested day")
        return self


class Message(Record):
    """Saved user or assistant message with optional result metadata."""

    id: str
    role: Literal["user", "assistant"]
    text: str = Field(max_length=20000)
    candidates: list[Location] | None = Field(default=None, max_length=6)
    error: bool | None = None
    resultId: str | None = None

    @field_validator("candidates", "error", "resultId", mode="before")
    @classmethod
    def optional_not_null(cls, value):
        """Allow optional message fields to be omitted, but reject explicit null."""
        if value is None:
            raise ValueError("Optional message fields must be omitted, not null")
        return value


class Conversation(Record):
    """Saved chat messages, timestamps, weather result, and pending state."""

    id: str = Field(min_length=1, max_length=120)
    title: str = Field(min_length=1, max_length=200)
    createdAt: str
    updatedAt: str
    messages: list[Message]
    result: Weather | None
    pendingId: str | None = None
    intent: Literal["current", "forecast", "rain"] | None = None
    _timestamps = field_validator("createdAt", "updatedAt")(valid_instant)

    @field_validator("pendingId", "intent", mode="before")
    @classmethod
    def optional_not_null(cls, value):
        """Reject explicit null for optional conversation state fields."""
        if value is None:
            raise ValueError("Optional conversation fields must be omitted, not null")
        return value


class History(Record):
    """Versioned container for all locally saved conversations."""

    version: Literal[1]
    conversations: list[Conversation]
