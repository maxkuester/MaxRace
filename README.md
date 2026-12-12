# MaxRace race data

Written every hour by the "Race data" job (`.github/workflows/race-data.yml` on `main`), read by the MaxRace apps. One commit only: the branch is replaced each time.

- `wind/wind-<model>.grb2` + `.json`: the latest complete run of each model, 10 m wind, cut to Liguria (43.5–44.7 N, 7.3–10.3 E).
  AROME 0.01°: Météo-France open data (data.gouv.fr), Licence Ouverte 2.0.
- `docs/<event>/index.json` + PDFs: the documents of each event's official notice board (racingrulesofsailing.org).

Forecast data: not for navigation.
