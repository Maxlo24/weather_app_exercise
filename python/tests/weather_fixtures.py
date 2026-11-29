from datetime import UTC, datetime

import httpx

NOW = datetime(2026, 11, 29, 9, 15, tzinfo=UTC)
PARIS = {
    "id": "relation:1",
    "name": "Paris",
    "label": "Paris, Île-de-France, France",
    "latitude": 48.8535,
    "longitude": 2.3484,
    "country": "France",
    "region": "Île-de-France",
    "importance": 0.9,
}

NOMINATIM = [{
    "place_id": 1,
    "osm_type": "relation",
    "osm_id": 1,
    "lat": "48.8535",
    "lon": "2.3484",
    "name": "Paris",
    "display_name": PARIS["label"],
    "type": "administrative",
    "class": "boundary",
    "addresstype": "city",
    "importance": 0.9,
    "address": {"city": "Paris", "state": "Île-de-France", "country": "France", "country_code": "fr"},
}]

SPRINGFIELDS = [
    {
        **NOMINATIM[0],
        "osm_id": 20 + index,
        "name": "Springfield",
        "display_name": f"Springfield, State {index}, USA",
        "lat": str(38 + index),
        "lon": "-89",
        "importance": importance,
        "address": {"state": f"State {index}", "country": "United States"},
    }
    for index, importance in enumerate([0.6, 0.58])
]


def raw_weather(units="metric"):
    temperature, wind, precipitation = ("°C", "km/h", "mm") if units == "metric" else ("°F", "mph", "inch")
    return {
        "timezone": "Europe/Paris",
        "utc_offset_seconds": 3600,
        "current": {
            "time": "2026-11-29T10:00",
            "interval": 900,
            "temperature_2m": 8.5 if units == "metric" else 47.3,
            "apparent_temperature": 6.2,
            "relative_humidity_2m": 72,
            "weather_code": 3,
            "wind_speed_10m": 12,
            "precipitation": 0,
        },
        "current_units": {
            "time": "iso8601",
            "temperature_2m": temperature,
            "apparent_temperature": temperature,
            "relative_humidity_2m": "%",
            "weather_code": "wmo code",
            "wind_speed_10m": wind,
            "precipitation": precipitation,
        },
        "daily": {
            "time": ["2026-11-29", "2026-11-30", "2026-12-01"],
            "temperature_2m_min": [4, 5, 3],
            "temperature_2m_max": [10, 11, 9],
            "weather_code": [3, 61, 1],
            "precipitation_probability_max": [0, 80, None],
            "precipitation_sum": [0, 2.4, None],
            "sunrise": ["2026-11-29T08:20", "2026-11-30T08:22", "2026-12-01T08:23"],
            "sunset": ["2026-11-29T17:00", "2026-11-30T17:00", "2026-12-01T16:59"],
        },
        "daily_units": {
            "time": "iso8601",
            "temperature_2m_min": temperature,
            "temperature_2m_max": temperature,
            "weather_code": "wmo code",
            "precipitation_probability_max": "%",
            "precipitation_sum": precipitation,
            "sunrise": "iso8601",
            "sunset": "iso8601",
        },
    }


def weather_args(resolution_id, location=PARIS, **overrides):
    return {
        "resolutionId": resolution_id,
        "latitude": location["latitude"],
        "longitude": location["longitude"],
        "units": "metric",
        "date": {"relative": 0},
        **overrides,
    }


def weather_transport(requests, *, search=NOMINATIM):
    def respond(request):
        requests.append(request)
        if request.url.host == "nominatim.openstreetmap.org":
            return httpx.Response(200, json=search)
        assert request.url.host == "api.open-meteo.com"
        units = "imperial" if request.url.params["temperature_unit"] == "fahrenheit" else "metric"
        return httpx.Response(200, json=raw_weather(units))

    return httpx.MockTransport(respond)
