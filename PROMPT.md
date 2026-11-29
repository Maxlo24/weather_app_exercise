Main goal : Build an app with a UI/front-end exposing an AI agent that is able to accurately give you the weather when prompted in natural language. For example, the app should accurately answer the following questions : “Hey, how cold is it in Paris?” or “Will it rain in New York tomorrow?”.


It should : 
Identify the resolved location clearly.
Have access to current time so it can get what is “today” and “tomorrow.”
Show units, the relevant date, and the data timestamp.
Describe rain predictions as forecasts, including probability or precipitation amounts when available.
Ask for clarification when a location cannot be resolved confidently.
Explain unsupported dates, unavailable data, and API failures clearly.

This data should be contained in a system prompt the agent sees, and this prompt should be fed with current date, and selected unit from settings, as well as guidelines for the rest of it. 

search_locations: resolve place names using Nominatim.
get_weather: retrieve current conditions and forecasts from Open-Meteo using coordinates.


The agent should have

In the backend logic: 

I would like to have an MCP to acces weather https://open-meteo.com/ to get accurate weather live and forecast from a given location. This MCP will be given as a skill/tool for the agent accessible from the UI

We must also be able to setup different LLM access (Mistral access, openAI like custom access) to use as a provider for the AI agent. 

We should also have an acces to a map with https://nominatim.openstreetmap.org/search so when a location is given we can have a visual feedback on the UI to make sure the agent understood us well. 

for the front end: 

I would like to have on the top a toolbar with the APP name "Home Agent" and settings.
On the home page it should be a sober chat box in the middle with "Ask anything to your home agent". when asking the chat should move to the right, and on the left it becomes a modular UI with the results of the agent. For exemple when asked for the wearher, once the result is gathered for a location it should show cards with actual weather, an other one with forcast, and under a map to make sure of the location. 

Top toolbar: “Home Agent” and a Settings button.

Initial screen: a centered chat input with “Ask anything to your home agent.”

After the first message: move the conversation to a right-hand panel and display weather results on the left.

Results panel: current-weather card, forecast card, and a map showing the selected location.

Keep cards and chat answers consistent by using the same validated tool results.

Include clear loading, clarification, and error states.

In settings we can setup LLM providers and check it's working

The UI should follow Mistral theme and colors 

Use a lightweight map library such as Leaflet with an appropriate tile source and visible attribution. Nominatim supplies location data.

All this should be made buildable as an executable app

Provide : 
A working development command.

A build command producing a runnable macOS desktop application.

A concise README covering setup, architecture, provider configuration, MCP tools, limitations, and verification.