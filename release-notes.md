## Sync safety

- The home screen counts rejected, filtered, and dropped sync changes and links to their details and actions.
- While both devices are online and both queues are empty, the existing device heartbeat compares five aggregate figures: profit, drawer, stock value, customer balance, and supplier balance. A mismatch names the figure and offers one tap to start the existing full comparison. No customer names or row data are added to the heartbeat.
- Firestore permission refusals for compare requests have a separate Arabic explanation.

### Known release limitation

The release checks validate the repository's `firestore.rules`, but do not deploy rules or verify that Firebase Console has the same rules. Before publishing, open Firebase Console > Build > Firestore Database > Rules for this app's project and compare the deployed rules with the repository's `firestore.rules`. Do not publish if they differ. The one-line source check is `npx tsx tests/firestore_rules_smoke.ts`.
