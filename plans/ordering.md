# Ordering boards

Status (2027-01-01): steps 1 and 2 are built and go out with the fourth landing, once the page test has passed on the build host. Part of B4 in [parity.md](parity.md); the parts database in B4 is its own work.

## Goal

From the board to a board house's order page in a few clicks, with the files made the way that house wants them. Nobody has to know which layers, which drill format, or which column names.

## Decisions

- Cameron, 2027-01-01, to "a few clicks for PCBWay and AISLER, then a prepared download for JLCPCB, then JLCPCB's API": "yes. build it all".
- **Order Boards… in the board editor's ⋯ menu**, beside Fabrication Outputs…, with one dialog for every board house.
- **The design leaves only on a click that says so.** The dialog names the house and the files before anything is sent. Opening the dialog sends nothing. Only the house's own `https` address, set in the code, gets the files.
- **The server sends them**, because the houses' upload addresses don't answer other sites' pages. It follows only links back to the same house.
- **People who can only view a board can't send it from here.** They can download the files, as they can with Fabrication Outputs.
- **The order is placed at the house**, in the person's own account there. SharedCopper never sees payment details and never places an order by itself.
- **The files don't depend on the board's plot settings.** An order needs the same layers each time: copper, mask, paste, silkscreen, and the board's edge, with the silkscreen clipped by the mask, absolute origins, and zones filled.
- **Names in text, no logos.** JLCPCB's API rules don't allow its marks on other sites.
- One seam, `BoardHouse` in `server/src/ordering.ts`: how a house wants its files, and how it takes them (`upload`, or none: a download and a link).

## What each house takes

- **PCBWay:** the open-source plug-in (MIT) posts a zip to `/Common/KiCadUpFile/` with `boardWidth`, `boardHeight`, and `boardLayer`; the answer has `redirect`.
- **AISLER:** the open-source plug-in (MIT) gets `/p/new.json?ref=KiCadPush`, posts the zip to the `upload_url` in the answer with a title, then asks `callback` until `progress` is 100, and opens `redirect`. No terms of use for the address were found (2027-01-01).
- **JLCPCB:** no upload without its API. BOM columns: `Comment`, `Designator`, `Footprint`, `JLCPCB Part #`. Placement columns: `Designator`, `Mid X`, `Mid Y`, `Rotation`, `Layer`, in millimeters. Its KiCad guide recommends the Fabrication Toolkit plug-in "to fix part rotations/positions".

## Placement for JLCPCB

- A part on the bottom is turned to `180 - rotation`. JLCPCB's pages don't say so; two widely used plug-ins (Fabrication Toolkit, kicad-jlcpcb-tools) both do it.
- The corrections per footprint name come from the Fabrication Toolkit's table (Apache-2.0), kept with its notice.
- The fields `FT Rotation Offset`, `FT Position Offset`, `FT Origin`, and `FT Layer Override` of that plug-in work here too, so a design that was ordered with it comes out the same.
- A through-hole part is placed by the middle of its pads, a surface-mount part by its anchor.
- The dialog says to check the placement in JLCPCB's own preview.

## Steps

- [ ] 1. Files, PCBWay, and AISLER
  - [x] `order-board.ts` and `order-files.ts`: the files for each house
  - [x] `ordering.ts` and its routes, with tests against stand-ins (`server/test/ordering-test.ts`: 37 checks with KiCad's real exports)
  - [x] The dialog (`app/src/collab/order-dialog.ts`) and its page test (`app/test/order.mjs`), which hasn't run yet: the build host is booked until 2027-01-01 8:00 AM PST
  - [ ] The page test passes, and the dialog looked at in its screenshots
  - [x] One upload of a made-up test board to each house, to see that its order page opens
- [ ] 2. JLCPCB: the files as a download, and a link to its order page (built with step 1; its test is the same)
- [x] The guide, and a review of the texts (Gemini, 2027-01-01)
- [ ] 3. JLCPCB's API. Needs access: **Cameron applies**, from the JLCPCB account with the most orders (their review looks at past orders). To find out from its documentation: whether an order can go into each person's own account

## Findings

- 2027-01-01: PCBWay and AISLER both took a made-up board (40 × 25 mm, 4 layers, 7 parts) from `ordering.ts`. PCBWay answered in 0.3 s with an order page that had 4 layers set, and the zip and a BOM made from it listed. AISLER read it in 6 s.
- KiCad's demos, with 63 to 186 parts: 1 to 9 s for the files that every house gets, and 2 to 15 s more for AISLER's ODB++. The common ones are made once per revision, so looking at another house doesn't make them again.
- JLCPCB's API (its documentation needs a sign-in; this is from two open-source clients, not tried): `uploadGerber`, `calculate` for a price, and `create`, which takes the shipping address and orders in the account that the API key belongs to. So "one click" can't put an order into somebody's own JLCPCB account unless they have a key of their own. What the price part could do for everybody: a live price in the dialog.
- KiCad's placement CSV doesn't double a `"` in a value, so its rows are read by their shape (docs/upstream/README.md).

## Open questions

- Which JLCPCB account applies? Recommended: the one with the most orders.
- The privacy policy should name board houses as a service that somebody chooses to send a design to. Recommended: one more example in the existing line "With services you choose to connect". The text is Cameron's to approve.

## Not to do

- No orders, prices, or carts of our own.
- No uploads of anybody's real design in tests.
