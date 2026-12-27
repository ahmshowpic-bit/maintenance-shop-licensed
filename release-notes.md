## Sync safety

- The home screen counts rejected, filtered, and dropped sync changes and links to their details and actions.
- While both devices are online and both queues are empty, the existing device heartbeat compares five aggregate figures: profit, drawer, stock value, customer balance, and supplier balance. A mismatch names the figure and offers one tap to start the existing full comparison. No customer names or row data are added to the heartbeat.
- Firestore permission refusals for compare requests have a separate Arabic explanation.

### Firestore rules deployment

The release workflow validates the repository's `firestore.rules` and deploys it to the Fix Manager Firebase project before publishing. If the required `FIREBASE_SERVICE_ACCOUNT_JSON` repository secret is missing or deployment fails, the release stops.
