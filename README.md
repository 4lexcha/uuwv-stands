# Stands Finder UUWV

Подсказка стоянок для виртуальных диспетчеров FIR UUWV (VATSIM): прилетающие борта
берутся live из VATSIM Data API v3, рекомендации — свободные стоянки по справочнику
АИП с учётом занятости, НОТАМ-закрытий и правил операций.

**Live:** https://4lexcha.github.io/uuwv-stands/

## Статус

- **v0.1.0** (23.03.2026) — легаси: статический справочник стоянок UUWW
  (`index.html` в истории; после перехода Pages на GitHub Actions не публикуется).
- **v0.2.0** — feature-complete 06.12.2026, приёмка на живом трафике → тег релиза:
  live-прибытия v3 (опрос 20 с, пауза в скрытой вкладке), рекомендации по строкам
  АИП ACFT types (сверка 70 строк → ICAO DOC 8643), модель спецперронов
  (Внуково-2/СЛО — RSD, Внуково-5 — RFF), cargo-детект по эксплуатанту и
  всегда-грузовому типу, НОТАМ-цикл с paste-парсером, режим «симуляция прибытия»
  и тест-порт (КТА любого порта мира из OurAirports).
  ТЗ: [docs/TZ.md](docs/TZ.md). [CHANGELOG](CHANGELOG.md)

## Данные

- **АИП = правила**: строки ACFT types, доступы перронов, WARNING (закрытия 67–69A,
  сезонность 41A, временные 61B/62B) и приоритетная геометрия (таблицы координат
  Внуково-1/2/5, датум PZ-90.11). НОТАМ поверх — только вычитает.
- **EuroScope ese** (`[FREETEXT]` UUWV.ese) — игровая геометрия там, где АИП-таблиц
  нет (Внуково-3, СЛО); пересечение источников = целевая выборка.
- Сборка датасета: `tools/parse_ese_freetext.py` → `tools/build_stands_v2.py`
  (источники: `stands.json` v1, `data/aip-UUWW.json`, `data/ops-rules-UUWW.json`,
  `data/notams-cache.json`) → `data/stands-v2.json` (172 места).
- Сопоставления типов: `data/type-reference.json` (wing-коды + алиасы) и
  `data/aip-types-vnukovo1.json` (АИП-строка → ICAO → стоянки).

## Стек

React + TypeScript + Vite (в `app/`), статический сайт на GitHub Pages, без бэкенда
(VATSIM v3 API отдаёт CORS `*`).

## Разработка

```bash
cd app
npm ci
npm run dev      # локально
npm run build    # dist/ для Pages
```

Релизы: semver-тег `vX.Y.Z` + GitHub Release с заметками; Pages обновляется из `main`.

## Дисклеймер

Фан-проект для VATSIM. Не для реальной навигации. Данные VATSIM —
по их [data policy](https://data.vatsim.net/), с атрибуцией.

## Лицензия

[MIT](LICENSE) · © 2026 Alexander Chaykin
