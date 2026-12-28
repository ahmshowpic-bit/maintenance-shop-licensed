## الأدوات والمستلزمات — a section of its own

- A new section «الأدوات» collects everything the shop buys that is not a part sold inside a repair: tools and consumables (glue, tape, alcohol, wipes). Each row shows its type, quantity, price, the supplier it came from (or «شراء من بره» for a cash purchase) and the date.
- Four counters at the top: tools, consumables, this month's purchases, and what is running low. Filters: الكل / أدوات / مواد استهلاكية / نواقص.
- Two ways in, one dialog: a line on a supplier invoice (a debt on that supplier), or a cash purchase from outside the suppliers, paid out of the drawer with the balance shown before you confirm.
- Supplier invoice lines now carry a type — قطعة / أداة / مادة استهلاكية — and the invoice shows its split between what goes to المخزن and what goes to الأدوات.
- Tools and consumables never count in the stock value or the shortage report. Parts stay in المخزن exactly as before, and the drawer reconciliation on the capital screen shows the tools' value as its own line so the figures still add up.

## مرتجع للمورد

- A return is made from the purchase invoice line it came from, never from the supplier row, so the source is never guessed: open the supplier's statement, pick the line, and return.
- Returnable quantity = bought on that line minus what was already returned. The quantity leaves the shelf and the value comes off that supplier's balance; parts, tools and consumables can all go back.
- A cash purchase from outside the suppliers has no return. An invoice line with a return can no longer be deleted as if it never happened.

## المواد الاستهلاكية في التجهيز

- The parts picker at تجهيز now offers consumables too, marked «مادة استهلاكية». Their cost lands in the job cost and therefore in the profit, and their quantity goes down when they are used.
- A consumable is used up: removing it from a job never puts it back on the shelf. A part still returns when it was not used.

## الضمان في شاشة التجهيز

- The warranty is now set right where the job is priced: a «الضمان» section beside «التسعير والخصم», and «تحديد الضمان» next to the warranty value in the device details. The choice saves the moment it is picked.

## Sync safety

- The home screen counts rejected, filtered, and dropped sync changes and links to their details and actions.
- While both devices are online and both queues are empty, the existing device heartbeat compares five aggregate figures: profit, drawer, stock value, customer balance, and supplier balance. A mismatch names the figure and offers one tap to start the existing full comparison. No customer names or row data are added to the heartbeat.
- Firestore permission refusals for compare requests have a separate Arabic explanation.

### Firestore rules deployment

The release workflow validates the repository's `firestore.rules` and deploys it to the Fix Manager Firebase project before publishing. If the required `FIREBASE_SERVICE_ACCOUNT_JSON` repository secret is missing or deployment fails, the release stops.
