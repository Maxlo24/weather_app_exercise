"""Nominatim place resolution and Open-Meteo weather retrieval."""

from __future__ import annotations

import asyncio
import unicodedata
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from math import isfinite
from typing import Annotated, Any, Literal, NotRequired
from uuid import uuid4

import httpx
from pydantic import BaseModel, BeforeValidator, ConfigDict, Field, FiniteFloat, TypeAdapter, ValidationError, with_config
from typing_extensions import TypedDict

from .weather import iso_utc, normalize_weather

_LOCATION_TTL = timedelta(minutes=10)
_WEATHER_TTL = timedelta(minutes=2)
_HTTP_TIMEOUT = 15
_HEADERS = {
    "Accept": "application/json",
    "User-Agent": "HomeAgent/1.0 (desktop weather application; explicit user searches)",
}
_UNIT_PARAMS = {"metric": ("celsius", "kmh", "mm"), "imperial": ("fahrenheit", "mph", "inch")}


class SearchArguments(TypedDict):
    """Arguments for resolving a user-supplied place name."""

    query: Annotated[str, Field(
        min_length=2,
        max_length=200,
        description="City/place, including region or country if the user provided them.",
    )]


def _accept_integral_float(value: Any) -> Any:
    """Accept integer-valued JSON floats as calendar-day offsets."""
    # JSON uses a single number type. Keep integer-valued offsets compatible with MCP clients.
    return int(value) if isinstance(value, float) and value.is_integer() else value


@with_config(ConfigDict(extra="forbid", strict=True))
class _RelativeDate(TypedDict):
    """A calendar-day offset in the resolved location's timezone."""

    relative: Annotated[int, BeforeValidator(_accept_integral_float), Field(ge=-3660, le=3660)]


@with_config(ConfigDict(extra="forbid", strict=True))
class _AbsoluteDate(TypedDict):
    """An explicit calendar date in YYYY-MM-DD form."""

    absolute: Annotated[str, Field(pattern=r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$")]


@with_config(ConfigDict(strict=True))
class WeatherArguments(TypedDict):
    """Arguments for weather at an accepted location, date, and unit system."""

    resolutionId: Annotated[str, Field(min_length=1)]
    latitude: Annotated[FiniteFloat, Field(ge=-90, le=90)]
    longitude: Annotated[FiniteFloat, Field(ge=-180, le=180)]
    units: Literal["metric", "imperial"]
    date: _RelativeDate | _AbsoluteDate
    intent: NotRequired[Annotated[Literal["current", "forecast", "rain"], Field(
        description="Question type. Future temperature questions use forecast; precipitation questions use rain.",
    )]]


class _NominatimLocation(BaseModel):
    """Validated location fields returned by Nominatim."""

    model_config = ConfigDict(strict=True)
    osm_type: str
    osm_id: int
    lat: str
    lon: str
    name: str = ""
    display_name: str
    importance: FiniteFloat = 0
    address: dict[str, str] = Field(default_factory=dict)


_nominatim_rows = TypeAdapter(list[_NominatimLocation])
_weather_arguments = TypeAdapter(WeatherArguments)


@dataclass(frozen=True)
class _Entry[T]:
    """A cached value with its original creation timestamp."""

    value: T
    at: datetime


def _fold(value: str) -> str:
    """Normalize accents, case, and surrounding whitespace for place matching."""
    return "".join(
        character for character in unicodedata.normalize("NFD", value) if not unicodedata.combining(character)
    ).lower().strip()


def _parse_candidates(raw: object) -> list[dict[str, Any]]:
    """Validate, rank, and deduplicate Nominatim location candidates."""
    try:
        rows = _nominatim_rows.validate_python(raw)
    except ValidationError:
        raise ValueError("Nominatim returned invalid location data. Please retry.") from None

    candidates: list[dict[str, Any]] = []
    for row in sorted(rows, key=lambda row: row.importance, reverse=True):
        try:
            latitude, longitude = float(row.lat), float(row.lon)
        except ValueError:
            raise ValueError("Nominatim returned invalid location coordinates.") from None
        if not (isfinite(latitude) and abs(latitude) <= 90 and isfinite(longitude) and abs(longitude) <= 180):
            raise ValueError("Nominatim returned invalid location coordinates.")
        name = row.name if "name" in row.model_fields_set else row.display_name.split(",", 1)[0]
        candidates.append({
            "id": f"{row.osm_type}:{row.osm_id}",
            "name": name,
            "label": row.display_name,
            "latitude": latitude,
            "longitude": longitude,
            "country": row.address.get("country", ""),
            "region": row.address.get("state", ""),
            "importance": row.importance,
        })

    return [
        candidate for index, candidate in enumerate(candidates)
        if not any(
            _fold(candidate["name"]) == _fold(previous["name"])
            and candidate["country"] == previous["country"]
            and abs(candidate["latitude"] - previous["latitude"]) < 0.1
            and abs(candidate["longitude"] - previous["longitude"]) < 0.1
            for previous in candidates[:index]
        )
    ]


class WeatherServices:
    """Resolve places and retrieve validated weather with local caching."""

    def __init__(
        self,
        client: httpx.AsyncClient | None = None,
        now: Callable[[], datetime] | None = None,
        min_search_interval: float = 1.1,
    ) -> None:
        """Set up HTTP access, the clock, request pacing, and temporary caches."""
        self._owns_client = client is None
        self._client = client if client is not None else httpx.AsyncClient()
        self.now = now if now is not None else lambda: datetime.now(UTC)
        self._min_search_interval = min_search_interval
        self._search_lock = asyncio.Lock()
        self._last_search_start: float | None = None
        self._searches: dict[str, _Entry[list[dict[str, Any]]]] = {}
        self._pending: dict[str, _Entry[dict[str, Any]]] = {}
        self._resolutions: dict[str, _Entry[dict[str, Any]]] = {}
        self._weather: dict[tuple[float, float, str], _Entry[object]] = {}

    async def close(self) -> None:
        """Close the HTTP client only when this service created it."""
        if self._owns_client:
            await self._client.aclose()

    async def _json(self, url: str, service: str, params: dict[str, str | float]) -> object:
        """Fetch service JSON with timeouts and readable upstream errors."""
        try:
            async with asyncio.timeout(_HTTP_TIMEOUT):
                response = await self._client.get(url, params=params, headers=_HEADERS, timeout=_HTTP_TIMEOUT)
        except (httpx.TimeoutException, TimeoutError):
            raise ValueError(f"{service} timed out. Check your connection and retry.") from None
        except httpx.RequestError:
            raise ValueError(f"Cannot reach {service}. Check your internet connection and retry.") from None

        if response.status_code == 429:
            retry_after = response.headers.get("Retry-After")
            delay = f" ({retry_after} seconds suggested)" if retry_after else ""
            raise ValueError(f"{service} rate limit reached. Please wait{delay} before retrying.")
        if not response.is_success:
            raise ValueError(f"{service} is unavailable (HTTP {response.status_code}). Please retry later.")
        try:
            return response.json()
        except (ValueError, UnicodeError):
            raise ValueError(f"{service} returned invalid data. Please retry.") from None

    def _prune_caches(self, now: datetime) -> None:
        """Remove expired search, location, and weather cache entries."""
        for cache in (self._searches, self._pending, self._resolutions, self._weather):
            for key, entry in list(cache.items()):
                if now - entry.at > _LOCATION_TTL:
                    del cache[key]

    async def _search_candidates(self, clean: str, key: str) -> list[dict[str, Any]]:
        """Reuse cached places or run a serialized, rate-paced search."""
        cached = self._searches.get(key)
        if cached is not None:
            return cached.value
        async with self._search_lock:
            cached = self._searches.get(key)
            if cached is not None:
                return cached.value
            loop = asyncio.get_running_loop()
            if self._last_search_start is not None:
                delay = self._min_search_interval - (loop.time() - self._last_search_start)
                if delay > 0:
                    await asyncio.sleep(delay)
            self._last_search_start = loop.time()
            raw = await self._json(
                "https://nominatim.openstreetmap.org/search",
                "Nominatim",
                {"q": clean, "format": "jsonv2", "addressdetails": "1", "limit": "6", "accept-language": "en"},
            )
            candidates = _parse_candidates(raw)
            self._searches[key] = _Entry(candidates, self.now())
            return candidates

    async def search(self, query: str) -> dict[str, Any]:
        """Resolve a place or return candidates requiring user clarification."""
        clean = query.strip()
        if not 2 <= len(clean) <= 200:
            raise ValueError("Enter a place name between 2 and 200 characters.")
        key = _fold(clean)
        self._prune_caches(self.now())
        candidates = await self._search_candidates(clean, key)
        if not candidates:
            return {
                "status": "not_found",
                "candidates": [],
                "message": "No matching location found. Please include a city, region, or country.",
            }

        at = self.now()
        for location in candidates:
            self._pending[location["id"]] = _Entry(location, at)
        public_candidates = [location.copy() for location in candidates]
        first = candidates[0]
        exact = _fold(first["name"]) == key.split(",", 1)[0].strip()
        if len(candidates) == 1 or (exact and first["importance"] - candidates[1]["importance"] >= 0.15):
            return {
                "status": "resolved",
                "candidates": public_candidates,
                "resolutionId": self.accept_candidate(first["id"])["resolutionId"],
            }
        return {
            "status": "clarification_required",
            "candidates": public_candidates,
            "message": "Which location did you mean? Please select a place or add its region/country.",
        }

    def accept_candidate(self, id: str) -> dict[str, Any]:
        """Issue a temporary resolution ID for a current location candidate."""
        selected = self._pending.get(id)
        if selected is None or self.now() - selected.at > _LOCATION_TTL:
            raise ValueError("Please search again and select a returned location.")
        resolution_id = str(uuid4())
        self._resolutions[resolution_id] = selected
        return {"location": selected.value.copy(), "resolutionId": resolution_id}

    async def get_weather(self, args: dict[str, Any]) -> dict[str, Any]:
        """Check the accepted location and return cached or newly fetched weather."""
        try:
            arguments = _weather_arguments.validate_python(args)
        except ValidationError:
            raise ValueError("Invalid weather request. Check the location, units and date.") from None
        accepted = self._resolutions.get(arguments["resolutionId"])
        if accepted is None or self.now() - accepted.at > _LOCATION_TTL:
            raise ValueError("Resolve and select an accepted location before requesting weather.")
        location = accepted.value
        latitude, longitude, units = arguments["latitude"], arguments["longitude"], arguments["units"]
        if abs(location["latitude"] - latitude) > 0.00001 or abs(location["longitude"] - longitude) > 0.00001:
            raise ValueError("Weather coordinates do not match the accepted location.")

        key = (latitude, longitude, units)
        entry = self._weather.get(key)
        if entry is None or self.now() - entry.at > _WEATHER_TTL:
            at = self.now()
            temperature, wind, precipitation = _UNIT_PARAMS[units]
            raw = await self._json(
                "https://api.open-meteo.com/v1/forecast",
                "Open-Meteo",
                {
                    "latitude": latitude,
                    "longitude": longitude,
                    "timezone": "auto",
                    "forecast_days": "16",
                    "temperature_unit": temperature,
                    "wind_speed_unit": wind,
                    "precipitation_unit": precipitation,
                    "current": "temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,precipitation",
                    "daily": "temperature_2m_min,temperature_2m_max,weather_code,precipitation_probability_max,precipitation_sum,sunrise,sunset",
                },
            )
            # Validate the provider response before caching, independently of the requested date.
            normalize_weather(raw, location, units, {"relative": 0}, self.now())
            entry = _Entry(raw, at)
            existing = self._weather.get(key)
            if existing is None or existing.at <= at:
                self._weather[key] = entry

        result = normalize_weather(entry.value, location, units, arguments["date"], self.now())
        result["retrievedAt"] = iso_utc(entry.at)
        return result
