import asyncio
from datetime import timedelta

import httpx
import pytest

from home_agent.services import WeatherServices
from weather_fixtures import NOMINATIM, NOW, PARIS, SPRINGFIELDS, raw_weather, weather_args, weather_transport


async def test_search_cache_handles_empty_results_and_case_and_ignores_untrusted_coordinates():
    requests = []
    async with httpx.AsyncClient(transport=weather_transport(requests, search=[])) as client:
        service = WeatherServices(client=client, now=lambda: NOW)
        assert (await service.search("Nowhere"))["status"] == "not_found"
        assert (await service.search(" nowhere "))["candidates"] == []
        with pytest.raises(ValueError, match="accepted location"):
            await service.get_weather(weather_args("invented-resolution"))
        assert len(requests) == 1
        assert requests[0].url.params["q"] == "Nowhere"


async def test_search_deduplicates_nearby_same_name_and_country_and_keeps_full_labels():
    requests = []
    similar = {**NOMINATIM[0], "osm_id": 2, "lat": "48.86", "importance": 0.85}
    unrelated = {**NOMINATIM[0], "osm_id": 3, "lat": "33.66", "importance": 0.65}
    transport = weather_transport(requests, search=[similar, unrelated, *NOMINATIM])
    async with httpx.AsyncClient(transport=transport) as client:
        service = WeatherServices(client=client, now=lambda: NOW)
        result = await service.search("Paris, France")
        assert result["status"] == "resolved"
        assert result["candidates"][0] == PARIS
        assert [candidate["id"] for candidate in result["candidates"]] == ["relation:1", "relation:3"]
        assert requests[0].url.params["limit"] == "6"
        assert "HomeAgent" in requests[0].headers["User-Agent"]


async def test_location_acceptance_expires_after_ten_minutes():
    now = NOW
    requests = []
    async with httpx.AsyncClient(transport=weather_transport(requests, search=SPRINGFIELDS)) as client:
        service = WeatherServices(client=client, now=lambda: now)
        result = await service.search("Springfield")
        first, second = result["candidates"]
        accepted = service.accept_candidate(first["id"])
        now += timedelta(minutes=10, seconds=1)
        with pytest.raises(ValueError, match="select a returned location"):
            service.accept_candidate(second["id"])
        with pytest.raises(ValueError, match="accepted location"):
            await service.get_weather(weather_args(accepted["resolutionId"], first))
        assert len(requests) == 1


async def test_weather_cache_shares_dates_and_refreshes_sources_after_two_minutes():
    now = NOW
    requests = []
    async with httpx.AsyncClient(transport=weather_transport(requests)) as client:
        service = WeatherServices(client=client, now=lambda: now)
        resolved = (await service.search("Paris"))["resolutionId"]
        args = weather_args(resolved)
        initial = await service.get_weather(args)
        now += timedelta(seconds=120)
        reused = await service.get_weather({**args, "date": {"relative": 1}})
        assert reused["requestedDate"] == "2026-11-30"
        assert reused["retrievedAt"] == initial["retrievedAt"]
        assert len(requests) == 2
        imperial = await service.get_weather({**args, "units": "imperial"})
        assert imperial["units"] == {"temperature": "°F", "wind": "mph", "precipitation": "inch"}
        assert requests[-1].url.params["wind_speed_unit"] == "mph"
        now += timedelta(seconds=1)
        refreshed = await service.get_weather(args)
        assert refreshed["retrievedAt"] == "2026-11-29T09:17:01.000Z"
        assert len(requests) == 4


async def test_malformed_weather_does_not_poison_the_cache():
    weather_calls = 0

    def respond(request):
        nonlocal weather_calls
        if request.url.host == "nominatim.openstreetmap.org":
            return httpx.Response(200, json=NOMINATIM)
        weather_calls += 1
        if weather_calls == 1:
            return httpx.Response(200, json={"timezone": "Europe/Paris"})
        return httpx.Response(200, json=raw_weather())

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        service = WeatherServices(client=client, now=lambda: NOW)
        resolved = (await service.search("Paris"))["resolutionId"]
        with pytest.raises(ValueError, match="invalid weather data"):
            await service.get_weather(weather_args(resolved))
        assert (await service.get_weather(weather_args(resolved)))["source"] == "Open-Meteo"
        assert weather_calls == 2


@pytest.mark.parametrize(
    ("response", "message"),
    [
        (httpx.Response(429, headers={"Retry-After": "30"}), "rate limit.*30 seconds"),
        (httpx.Response(503), "unavailable.*503"),
        (httpx.Response(200, text="not JSON"), "invalid data"),
        (httpx.Response(200, json=[{"osm_id": 1}]), "invalid location data"),
        (httpx.Response(200, json=[{**NOMINATIM[0], "lat": "NaN"}]), "invalid location coordinates"),
    ],
)
async def test_search_surfaces_upstream_errors(response, message):
    async with httpx.AsyncClient(transport=httpx.MockTransport(lambda _: response)) as client:
        service = WeatherServices(client=client, now=lambda: NOW)
        with pytest.raises(ValueError, match=message):
            await service.search("Paris")


async def test_search_requests_are_paced_with_a_frozen_wall_clock():
    starts = []

    async def respond(_):
        starts.append(asyncio.get_running_loop().time())
        return httpx.Response(200, json=NOMINATIM)

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        service = WeatherServices(client=client, now=lambda: NOW, min_search_interval=0.04)
        await asyncio.gather(service.search("Paris"), service.search("Berlin"), service.search("Paris"))
        assert len(starts) == 2
        assert starts[1] - starts[0] >= 0.035
