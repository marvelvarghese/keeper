# Epic: keeper-apps (KQ)

**A page can work like an app: a petrol tracker, a diary, a CRM. It is made of
Keeper's own blocks over Keeper's own databases, arranged by AI or by hand. No
outside code runs in a page.**

For people who keep track of something and want more than a table, without
building it.

## Status

| Field | Value |
|-------|-------|
| Status | In progress |
| Cluster | **KQ** |
| Builds on | keeper-databases (KD) and keeper-databases-plus (KA): the data, its totals and charts · keeper-blocks (KB): the one schema, buttons · keeper-chat (KH): Ask and its proposals |
| Decisions locked | (1) The data is ordinary databases, which stay when a block goes. (2) AI chooses blocks and their settings, never code. (3) The member sees the page before it is made. (4) The website first; the two phone apps once its design is final. (5) Two apps to begin with, Diary and CRM, turned on in Settings; no marketplace. |
| Design | `design.md` |

## Tasks

- KQ-1: A number property says which money it is, or what it counts.
- KQ-2: The piece block, in both schemas, with nothing yet to add one.
- KQ-3: The first kinds are drawn over live data, added and arranged by hand.
- KQ-4: The rest of the kinds.
- KQ-5: Apps in Settings: CRM with its deal board, then Diary.
- KQ-6: Ask makes a page that works like an app, shown before it is kept.
- KQ-7: The page is changed in words, and a note becomes data.

`IMPLEMENTATION-STATUS.md` says what shipped.
