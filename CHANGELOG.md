# Changelog

All notable changes to this integration are documented in this file. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project
uses [semantic versioning](https://semver.org/).

Describe each change under `## [Unreleased]` as you make it. The Release
workflow moves that section under the version it ships, and the section becomes
the notes of the version's GitHub Release.

## [Unreleased]

## [0.1.1] - 2026-12-03

### Added

- Prices of the NSW FuelCheck stations followed (up to 10, Tasmania with `TAS:code`), one device each, one price per
  fuel type, in Australian dollars per litre.
- "Cheapest fuel nearby" device: the lowest price of each fuel type within a circle, and its station.
- One grouped read of all prices per interval (1 to 24 hours), the token reused about 12 hours, every call counted in
  `/data` per Sydney month, stopped at 2 300 of the 2 500 calls of the free plan.
- Pauses after 429, 5xx and unexpected answers; credentials refused kept as salted 8-bit fingerprints, retried by the
  test button only.

[Unreleased]: https://github.com/LM1LC3N7/gladys-nsw-fuel-prices/compare/v0.1.1...HEAD
[0.1.1]: https://github.com/LM1LC3N7/gladys-nsw-fuel-prices/releases/tag/v0.1.1
