# keeper-apps (KQ) — Implementation status

As-built ≠ intent. This file records what actually shipped.

## KQ-1 as built

- `PropertyConfig` of a number has two new optional keys: `currency` (an ISO
  4217 code; absent is US dollars, as before) and `unit` (up to 12 characters,
  shown after a plain number). Both are in the property's JSON: no migration.
- The column's menu offers nine currencies and a field for the unit. A number
  first shown as money takes the currency of the region in the browser's
  language. Rupees are grouped the Indian way.
- A cell takes what it shows: `₹1,23,456.50`, `4.6 km`.
- **Not done:** charts write plain numbers, and both phone apps show every
  currency as US dollars and no unit.
