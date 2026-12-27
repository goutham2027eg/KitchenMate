# Screen and feedback matrix

Loading shows the screen name with indeterminate progress and Cancel. Errors retain input and offer Retry. Success returns to the current view. All states are simulations.

| Screen | Main action | Destination | Empty | Recovery | Error | Success |
|---|---|---|---|---|---|---|
| Welcome | Explore Kitchen Mate | Sign in | No featured items | Explore the pantry | Page unavailable | Welcome to Kitchen Mate |
| Sign in | Continue with Google | Dashboard | No connected account | Continue as guest | Sign-in interrupted | Account connected |
| Dashboard | See what to use first | Use first | Your pantry is empty | Add your first item | Couldn’t refresh dashboard | Dashboard updated |
| My Kitchen | Open pantry | Pantry | No storage zones in use | Add an item | Zones unavailable | Zone updated |
| Pantry | Scan an item | Scanner | No items match | Clear filters | Couldn’t save item | Item saved |
| Use first | Find a recipe | Recipes | Nothing expires soon | See your pantry | Reminder unavailable | Reminder updated |
| Groceries | Check budget | Budget | Your basket is empty | Browse recipes | Basket update failed | Basket saved |
| Maya | Start voice preview | Maya | No conversations yet | Try a kitchen command | Microphone unavailable | Voice preview · Listening… |
| Scanner | Review scan | Pantry | No photo selected | Choose a photo | Label unclear | Ready for review |
| Recipes | See missing ingredients | Groceries | No matching recipes | Change filters | Recipe search unavailable | Ingredients reviewed |
| Food waste | Review at-risk items | Use first | No discards recorded | See your pantry | Entry not saved | Entry recorded |
| Budget | View spending trends | Analytics | No limit set | Set a monthly limit | Limit not saved | Limit saved |
| Analytics | Explore food waste | Food waste | No purchases recorded | View groceries | Report unavailable | Report refreshed |
| Notifications | Review expiry dates | Use first | You’re all caught up | Manage alerts | Inbox offline | Marked as read |
| Profile | Open settings | Settings | Preferences not set | Review preferences | Changes not saved | Profile saved |
| Settings | Manage reminders | Notifications | No custom settings | Use defaults | Settings not saved | Settings saved |