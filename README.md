# meal-tracker-bot

A personal Telegram bot on a Cloudflare Worker for tracking calories, protein, carbs and fat. Send a meal photo or a description; Claude estimates it, the estimate is stored in D1, and the bot replies with the day's running total. A daily summary is sent at a time you choose. Only you can use it, plus any friends you give a password to, and photos are never stored.

## Setup

1. In Telegram, message @BotFather, send `/newbot`, and keep the bot token.

2. Install dependencies.

```sh
npm install
```

3. Create the database, then paste the printed id into `database_id` in `wrangler.jsonc`. If your Wrangler login can see more than one Cloudflare account, it asks which one to use here and again at deploy; to make the choice permanent, add `"account_id": "<id>"` to `wrangler.jsonc` (`npx wrangler whoami` lists the ids).

```sh
npx wrangler d1 create meal-tracker
```

4. Create the tables.

```sh
npm run db:migrate:remote
```

5. Set the secrets. Each command prompts for the value.

The bot token from BotFather:

```sh
npx wrangler secret put TELEGRAM_BOT_TOKEN
```

The webhook secret is a value you make up (1-256 characters of `A-Z a-z 0-9 _ -`). Generate one and keep it for step 7:

```sh
openssl rand -hex 32
```

```sh
npx wrangler secret put TELEGRAM_WEBHOOK_SECRET
```

An API key from the Claude Console:

```sh
npx wrangler secret put ANTHROPIC_API_KEY
```

Your Telegram user id. You will learn it in step 8, so enter `0` for now:

```sh
npx wrangler secret put ALLOWED_USER_ID
```

6. Deploy. Note the Worker URL it prints.

```sh
npm run deploy
```

7. Register the webhook, replacing the three placeholders.

```sh
curl "https://api.telegram.org/bot<bot-token>/setWebhook" \
  -H "content-type: application/json" \
  -d '{"url":"https://<worker>/telegram/webhook","secret_token":"<webhook-secret>","allowed_updates":["message","edited_message"]}'
```

8. Send `/id` to your bot, then set `ALLOWED_USER_ID` to the number it replies with.

```sh
npx wrangler secret put ALLOWED_USER_ID
```

## Letting friends in

1. Choose a password that is hard to guess, because everyone who joins uses your Claude API key. This prints one:

```sh
openssl rand -hex 8
```

2. Set it. It takes effect at once, without a deploy.

```sh
npx wrangler secret put ACCESS_PASSWORD
```

3. Give your friends the bot's Telegram name and the password. They press Start and send the password as a message, once.

You get a message when someone joins. Everyone has their own meals, targets, notes, recipes and daily summary, and nobody sees anyone else's in the bot. As the owner of the database you could read all of it. `TIMEZONE` applies to everyone.

Case and spaces around the password do not matter. After five wrong tries a person has to wait an hour. `/users` lists who is in, with their Telegram IDs because two people can have the same name; a friend can see their own with `/id`. `/remove 2` removes number 2 and shows the new list, since later people move up; what the person logged is kept. Changing the password does not affect people who are already in, but keeps a removed person from rejoining. To let nobody new in, delete it with `npx wrangler secret delete ACCESS_PASSWORD`. Without a password the bot does not answer strangers, except to `/id`.

There is no limit on how much a friend can use. Set a monthly spend limit in the Claude Console if you want a ceiling.

## Logging with one tap on an iPhone

A shortcut can log a saved meal without opening Telegram. Only the owner can do this.

1. Save the meal in the bot, for example with `/save protein`.
2. Send `/key` to the bot and copy the key. It can only log your saved meals. Only its hash is stored, and sending `/key` again replaces it.
3. In the Shortcuts app, make a new shortcut with the action Get Contents of URL:
   - URL: `https://<your worker>/log`
   - Method: POST
   - Headers: `Authorization`, with the key as its value
   - Request Body: JSON, with a Text field `meal` and the saved meal's name as its value
4. Add the action Show Notification with Contents of URL as its text. It is the only sign of a key that has been replaced, or of an answer that Telegram did not deliver.
5. Name the shortcut, run it once and allow it to connect.
6. Add a Shortcuts widget to the Home Screen and choose the shortcut.

The bot answers in Telegram as if you had typed the name. For another meal, duplicate the shortcut and change the name. Each tap logs the meal once more, and `/undo` removes the last one.

## Usage

- Send a photo of a meal. A caption improves the estimate: weights, ingredients, brand, cooking method, or "I ate half" all override what the photo suggests. A nutrition label in the photo is read directly.
- Photos sent together as an album are one meal, for example a protein bar and its label. The first is logged at once and each of the others is added to that meal, with a reply of its own.
- Or just describe what you ate, in English or Swedish.
- Name a restaurant, chain, brand or packaged product ("bastard burgers double cheeseburger") and Claude searches the web for its published nutrition figures. The page they came from is stored with the meal but not shown in the reply. When nothing is published it estimates as usual. Home-cooked and unbranded food is not looked up, and neither is a photo without a caption. A lookup is slower and costs more: $10 per 1,000 searches, plus the tokens of the results.
- Every meal has calories, protein, carbs and fat, and so do totals, saved meals, recipes and suggestions. Lists keep to calories and protein on each line, whether of meals, ingredients or the days of `/week`, and have carbs and fat in the total or average. Targets are for calories and protein only. Carbs are counted without fibre, as on European labels. Meals, saved meals and recipes stored before carbs and fat were tracked have none, and logging such a saved meal gives a meal without them. A total that includes one shows the rest with a plus ("120+ g carbs"), and a weekly average is only given for them when every meal counted has them.
- Check a meal before you eat it with `/check` and a description, or send a photo with `/check` as its caption (any words after it describe the meal). The reply shows its calories, protein, carbs and fat and what today would come to with it. Nothing is logged until you reply "log it", which logs exactly what was shown, without estimating it again. Say what to change ("double chicken, no sauce") to get a new check instead. Saying that you ate it ("had it without the fries", "I had it yesterday") logs it that way.
- Ask what to order with `/suggest` and a restaurant. Claude searches the web for its menu and suggests up to four options that fit your aim per meal, or what is left of today's calorie target if that is less. From 17:00 it takes the meal to be your last and aims for all that is left, keeping room for daily meals not logged yet. With under 300 kcal left it suggests something light and says why. Without targets it picks the most protein for the calories. A `~` marks an estimated figure. Nothing is logged until you reply with an option's number, which logs that option with the figures found. It needs web search (`WEB_SEARCH`), and with up to three searches it is slower and costs more than a normal estimate.
- Start with the day for a meal you forgot: "1 jan: mcspicy", "yesterday: pizza", "thursday: shake". A day without a year is the latest one, and this also works for saved meals and photo captions. Naming the day in a sentence works too ("on Tuesday I had sushi"), up to a year back, and so does replying "that was yesterday" to move a meal. A day runs from 04:00 to 04:00, so a snack at half past midnight counts towards the evening before.
- To correct an estimate, send the correction as your next message ("that was a sticky toffee pudding", "the rice was 300 g"). Within an hour of the meal the bot works out whether your text corrects it or is something new, and a corrected meal is updated in place, never counted twice. Replying to the estimate, or to your original message, always corrects that meal, at any time. So does editing your original message, if the webhook is registered for `edited_message` as in the setup.
- Log a saved meal by sending its number or its name: it is logged instantly, without a model call. A saved meal is a snapshot of the meal it was saved from, so later corrections to that meal do not change it. To change it, send `/edit` with its name or number and the change ("/edit breakfast oat milk instead of milk"): it keeps its name, number and daily mark, nothing is logged, and meals already logged stay as they were. When you correct a meal that you logged from a saved one, the bot also asks whether to change the saved one to match. Send "yes" as your next message within an hour, or reply "yes" to the corrected meal at any time. Anything else leaves it alone. Saved meals are numbered 1, 2, 3 in the order you saved them. Forgetting one moves the later ones down by a number, and the reply shows the new list.
- Ask for a recipe with `/recipe` and a dish, optionally with what you have. Amounts you state are fixed, and weights are raw. Each portion aims for your daily targets minus the saved meals marked daily with `/daily`, divided by your number of main meals (3 unless set with `/plan`), unless the message says otherwise ("4 portions", "600 kcal each"). When the message does not, the bot checks the result against the aim and, if it is more than 10% off, asks once for adjusted amounts. Reply to a recipe with a change ("make it 6 portions", "no sesame oil") to revise it. A small change gets a short answer: what changed and any alternatives to a removed ingredient, with no title or numbers. Reply "full recipe" to see the whole updated recipe with its numbers. A recipe is not logged as a meal. Reply to it with `/save dinner` to keep one portion as a saved meal, and send "dinner" to log it with the recipe's own numbers. Without a reply, `/save` takes the last meal or recipe, whichever is newer. If you say that you ate it right after getting it, the bot answers with how to log it.
- Tell the bot about yourself once with `/memory`. Claude remembers nothing between calls, so the bot stores four notes and attaches them to requests. `food` (plate sizes, cooking fat, usual portions) goes with meal estimates and corrections. `place` (where you are, chains you visit) goes with `/suggest` and with meal estimates that may search the web. `recipes` (foods to avoid, equipment, time, cupboard, batch habits) goes with recipes and their changes. `body` (height, weight, age, sex, activity, goal) is sent to Claude only to read it into numbers: when you set it, again together with your next message when the bot has just asked you for a missing detail, and again by `/targets` or `/memory body` if an earlier read failed. Neither the body note nor your weights are ever sent with a meal. The targets themselves are worked out in the code, without Claude, from those numbers and your latest logged weight, using the Mifflin-St Jeor formula. It is a starting estimate, not medical advice. The bot also adds lasting facts it learns from your messages to the `food` and `recipes` notes, tells you each time with a "Remembered:" message, and never changes the `body` note or weights by itself.

| Command | Effect |
| --- | --- |
| `/today` | Today's meals and totals |
| `/week` | The last 7 days and their average. The average leaves out today, which is not finished. With at least three weigh-ins this week it also shows your average weight and the change from the week before |
| `/export` | Send every logged meal as two CSV files: one row per meal, and one row per day with its totals. Days with nothing logged are left out. Both have calories, protein, carbs and fat, rounded to whole kcal and grams. Carbs and fat are empty for a meal without them, and for a day with such a meal. The columns are separated by commas: if Excel shows each row in one column, as it can with Swedish settings, use Data > From Text/CSV instead of opening the file. Weights come in a third file, in grams, because a whole number is read as a number by every spreadsheet |
| `/export 30` | The same for the last 30 days, counting today |
| `/check mcspicy meal upsize` | A meal's calories, protein, carbs and fat, without logging it. Also works as a photo caption. Reply "log it" to log exactly what was shown |
| `/suggest mcdonalds` | What to order at a restaurant to fit your targets. Needs web search. Reply with an option's number to log it |
| `/undo` | Undo the last correction and bring the meal back as it was, or remove the last logged meal if nothing was corrected after it. A change to a saved meal with `/edit` or "yes" is undone in the same way, if it was the last thing you did |
| `/day 1 jan` | The meals and totals of another day. Also takes `yesterday`, `thursday`, `2 days ago`, `24/12` or `2026-01-01` |
| `/undo 1 jan 2` | Remove meal 2 of that day's list. The day is written as for `/day` |
| `/undo 2` | Remove meal 2 in today's `/today` list. The reply shows the list again, since later meals move up |
| `/save breakfast` | Save the last meal, or the one you reply to, under a name (up to 40 characters, not just a number). It gets the next number; saving the same name again keeps its number |
| `/recipe japanese curry 840g chicken breast` | A recipe with portions sized to your targets. Reply `/save <name>` to keep one portion |
| `/meals` | List your saved meals with their numbers |
| `/edit breakfast no butter` or `/edit 2 no butter` | Change a saved meal, by name or number, without logging it. `/edit breakfast` shows what is in it |
| `/forget breakfast` or `/forget 2` | Delete a saved meal, by name or number. Later meals move down a number, and the reply lists the new numbering |
| `/goal` | Show daily targets |
| `/goal 1950 150` | Set targets: kcal (500-10000) and protein in grams (10-500). `/goal 2100` changes only the calories |
| `/plan` | Show your number of main meals, what you have every day, and what each main meal aims for |
| `/plan 3` | Set how many main meals you eat a day (1 to 8) |
| `/daily` | List the saved meals you have every day |
| `/daily oats` or `/daily 2` | Mark or unmark a saved meal, by name or number, as one you have every day. It is not logged by this; send its name or number when you have it |
| `/summary` | Turn the daily summary off or on. The reply says which, and the time when it is on |
| `/summary 2300` | Set its time (24-hour clock, in `TIMEZONE`) and turn it on. The colon is optional: `20`, `730`, `2030` and `20:30` all work. A time that has already passed today starts tomorrow |
| `/memory` | Show everything you have told the bot about yourself |
| `/memory food my plates are 27 cm` | Set a note: `food`, `place`, `recipes` or `body` (up to 800 characters). `/memory food` shows one, `/memory food clear` removes it |
| `/weight 74.2` | Log today's weight in kg (20-400). A second entry on the same day replaces the first |
| `/weight` | Show your latest weight |
| `/targets` | Suggest daily calorie and protein targets for your goal: lose weight (20% below maintenance, 2 g protein per kg), get lean (15% below, 2.2 g), body recomposition (5% below, 2.2 g), maintain (1.6 g) or build muscle (10% above, 1.8 g). They are only used if you send the `/goal` it shows. If details are missing, `/targets` and `/memory body` ask for them, and your next plain message within ten minutes is taken as the answer and added to the body note. |
| `/users` | Owner only: list the friends who can use the bot |
| `/remove 2` | Owner only: remove number 2 in `/users`. The reply shows the new list |
| `/key` | Owner only: get a new key for logging saved meals from a phone shortcut. The key before it stops working |
| `/id` | Show your Telegram user id |
| `/help` | List the commands |

## Local development

Create `.dev.vars` from the example and fill it in.

```sh
cp .dev.vars.example .dev.vars
```

Create the local tables.

```sh
npm run db:migrate:local
```

Start the Worker.

```sh
npm run dev
```

Trigger the cron. The summary is only sent within 15 minutes after your summary time, once a day, and only if you have logged a meal today.

```sh
curl "http://localhost:8787/cdn-cgi/local/scheduled?cron=*/5+*+*+*+*"
```

Run the tests. They use a local D1 and fake Telegram and Claude, and make no network calls.

```sh
npm test
```

Check types.

```sh
npm run typecheck
```

```sh
npm run typecheck:test
```

After changing `wrangler.jsonc`, regenerate `worker-configuration.d.ts`.

```sh
npm run types
```

## Configuration

Set under `vars` in `wrangler.jsonc`, then deploy.

| Variable | Default | Meaning |
| --- | --- | --- |
| `TIMEZONE` | `Europe/Stockholm` | IANA timezone that decides where a day starts and ends |
| `SUMMARY_HOUR` | `22` | Local hour (0-23) of the daily summary until you choose a time with `/summary` |
| `CLAUDE_MODEL` | `claude-sonnet-5-6` | Model used for everything. `claude-opus-5-6` costs roughly twice as much |
| `CLAUDE_EFFORT` | `medium` | `low`, `medium`, `high`, `xhigh` or `max` |
| `WEB_SEARCH` | `on` | Whether named brands and restaurants are looked up on the web. Only `off` turns it off |

The cron runs every 5 minutes and the Worker compares the local time with your chosen summary time, so it holds across daylight saving changes. A summary is sent on the first run at or after its time, so a time that is not on a 5-minute mark arrives up to 4 minutes late.
