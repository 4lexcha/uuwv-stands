# Stands Finder UUWV

Подсказка стоянок для виртуальных диспетчеров FIR UUWV (VATSIM): прилетающие борта
берутся live из VATSIM Data API v3, рекомендации — свободные стоянки по справочнику
АИП с учётом занятости и НОТАМ-закрытий.

**Live:** https://4lexcha.github.io/uuwv-stands/

## Статус

- **v0.1.0** (23.03.2026) — текущая опубликованная версия: статический справочник
  стоянок UUWW по типу ВС и терминалу, ручной ввод НОТАМ (`index.html`).
- **v0.2.0** — в разработке: React-версия с live-прибытиями и рекомендациями
  с учётом занятости. ТЗ: [docs/TZ.md](docs/TZ.md). [CHANGELOG](CHANGELOG.md)

## Стек

React + TypeScript + Vite, статический сайт на GitHub Pages, без бэкенда
(VATSIM v3 API отдаёт CORS `*`). Справочник стоянок — версионный JSON в репо
(источник координат — секторные файлы EuroScope UUWV + сверка по схемам).

## Разработка

```bash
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
