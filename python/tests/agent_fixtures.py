from datetime import datetime, timezone
from itertools import count
import json

import httpx


NOW = datetime(2026, 11, 29, 9, 15, tzinfo=timezone.utc)
SETTINGS = {
    "activeProviderId": "m",
    "units": "metric",
    "providers": [{
        "id": "m", "name": "Mistral", "type": "mistral",
        "baseURL": "https://api.mistral.ai/v1", "model": "mistral-small-latest",
        "apiKey": "secret-do-not-leak",
    }],
}
PARIS = {
    "id": "osm:1", "name": "Paris", "label": "Paris, Île-de-France, France",
    "latitude": 48.8535, "longitude": 2.3484, "country": "France",
    "region": "Île-de-France", "importance": 0.9,
}
NEW_YORK = {
    "id": "osm:2", "name": "New York", "label": "New York, New York, United States",
    "latitude": 40.7128, "longitude": -74.0060, "country": "United States",
    "region": "New York", "importance": 0.9,
}
SPRINGFIELDS = [
    {"id": "osm:3", "name": "Springfield", "label": "Springfield, Illinois, United States",
     "latitude": 38, "longitude": -89, "country": "United States",
     "region": "Illinois", "importance": 0.6},
    {"id": "osm:4", "name": "Springfield", "label": "Springfield, Missouri, United States",
     "latitude": 39, "longitude": -93, "country": "United States",
     "region": "Missouri", "importance": 0.58},
]


def weather_result(location, units, date):
    imperial = units == "imperial"
    new_york = location == NEW_YORK
    return {
        "id": "result-1", "location": location, "timezone": "America/New_York" if new_york else "Europe/Paris",
        "requestedDate": date, "retrievedAt": "2026-11-29T09:15:00.000Z",
        "source": "Open-Meteo", "unitSystem": units,
        "units": {
            "temperature": "°F" if imperial else "°C",
            "wind": "mph" if imperial else "km/h",
            "precipitation": "inch" if imperial else "mm",
        },
        "current": {
            "time": "2026-11-29T04:00" if new_york else "2026-11-29T10:00",
            "temperature": 47.3 if imperial else 8.5, "feelsLike": 6.2,
            "humidity": 72, "wind": 12, "precipitation": 0, "code": 3,
        },
        "days": [
            {"date": "2026-11-29", "low": 4, "high": 10, "code": 3,
             "rainProbability": 0, "precipitation": 0,
             "sunrise": "2026-11-29T08:20", "sunset": "2026-11-29T17:00"},
            {"date": "2026-11-30", "low": 5, "high": 11, "code": 61,
             "rainProbability": 80, "precipitation": 2.4,
             "sunrise": "2026-11-30T08:22", "sunset": "2026-11-30T17:00"},
        ],
    }


class WeatherTools:
    tools = [
        {"name": "search_locations", "description": "Find a city.",
         "inputSchema": {"type": "object", "properties": {"query": {"type": "string"}}}},
        {"name": "get_weather", "description": "Get validated weather.",
         "inputSchema": {"type": "object", "properties": {"resolutionId": {"type": "string"}}}},
    ]

    def __init__(self):
        self.calls = []
        self._resolutions = {}
        self._next_resolution = count()

    def select(self, id):
        location = next(c for c in [PARIS, NEW_YORK, *SPRINGFIELDS] if c["id"] == id)
        resolution = f"resolution-{next(self._next_resolution)}"
        self._resolutions[resolution] = location
        return {"resolutionId": resolution, "location": location}

    async def call(self, name, args):
        self.calls.append((name, dict(args)))
        if name == "search_locations":
            query = args["query"]
            if query == "Springfield":
                return {"status": "clarification_required", "candidates": SPRINGFIELDS}
            location = {
                "Paris": PARIS, PARIS["label"]: PARIS,
                "New York": NEW_YORK, "Springfield, Illinois": SPRINGFIELDS[0],
            }.get(query)
            if location is None:
                return {"status": "not_found", "candidates": [],
                        "message": "No matching location found. Please include a city, region, or country."}
            selected = self.select(location["id"])
            return {"status": "resolved", "resolutionId": selected["resolutionId"],
                    "candidates": [location]}
        assert name == "get_weather"
        location = self._resolutions[args["resolutionId"]]
        assert args["latitude"] == location["latitude"]
        assert args["longitude"] == location["longitude"]
        date_request = args["date"]
        date = date_request.get("absolute") or ["2026-11-29", "2026-11-30"][date_request["relative"]]
        return weather_result(location, args["units"], date)


def tool_reply(name, args, id="call-1"):
    return {"content": None, "tool_calls": [{
        "id": id, "type": "function",
        "function": {"name": name, "arguments": json.dumps(args) if not isinstance(args, str) else args},
    }]}


def search_reply(query="Paris"):
    return tool_reply("search_locations", {"query": query}, "search01")


def weather_reply(request, intent, units="imperial"):
    resolved = json.loads(next(message["content"] for message in reversed(request["messages"])
                               if message["role"] == "tool"))
    location = resolved["candidates"][0]
    return tool_reply("get_weather", {
        "resolutionId": resolved["resolutionId"], "latitude": location["latitude"],
        "longitude": location["longitude"], "units": units,
        "date": {"relative": 0 if intent == "current" else 1}, "intent": intent,
    }, "weather01")


def provider_client(replies, requests):
    replies = iter(replies)

    def respond(request):
        data = json.loads(request.content)
        requests.append(data)
        choice = next(replies)
        message = choice(data) if callable(choice) else choice
        return httpx.Response(200, json={"choices": [{"message": message}]})

    return httpx.AsyncClient(transport=httpx.MockTransport(respond))
