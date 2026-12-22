# Team 4613 scheduler

Builds weekly shifts for the five subteams from an Excel availability sheet.

## Run it

Needs Node.js 22.13 or newer.

```bash
npm install
```

```bash
npm start
```

The first time it starts, it prints a link. Open it to create the first captain account. After that, students join with the sign-up link on the **Access** tab, and everyone else through invite links made there.

Run the tests with `npm test`.

## Who can do what

| Role | Access |
| --- | --- |
| Captain, Mentor | Everything: all subteams, Students tab, Excel import, invites, roles. Only mentors can empty the database |
| Subteam leader | Sets possible times, builds and publishes for their own subteam only |
| Student | Sees the published schedules of their own subteams, and changes their own availability |

**Student sign-up link:** one link on the Access tab works for every student and does not expire. They sign up with the email they have on the Students tab, which gives the account their name, subteams and availability. The site does not check that they own that email, so share the link with the team only. Captains and mentors can replace the link, or remove an account the wrong person claimed.

Leaders, and students who join by an invite, choose their subteam from a list when they join. Captains and mentors can change anyone's role or subteam later. Being a "Subteam leader" account is separate from being the leader in the spreadsheet, which is only a label on the schedule.

## How shifts are chosen

There are three shifts: 8:30am to noon, noon to 4pm, and 4pm to 8pm. For each subteam and week you enter the number of days, then choose the possible shifts and the dates each could run. The scheduler then:

1. Counts who can make each possible shift. They must be free for the whole shift, except that being free from 1pm is enough for noon to 4pm. Everyone counts equally, including the leader.
2. Uses at most one shift per date, up to the number of days.
3. Picks the combination with the most people attending in total. If that ties, it picks the one that reaches the most different people, then the earliest in the week.

**Delete draft** removes a schedule that has not been published. If an earlier version was published, students keep seeing it.

Select **Require** under a possible time to make sure that shift is always in the schedule. Required shifts go in first, and the remaining days are filled as above. Two shifts on the same date can both be required, and a required shift stays in even if nobody is free, with a warning.

Apart from required shifts, a time nobody can make is never used. Someone in two subteams is not counted as free while they are booked with the other one, so whichever subteam is built first gets them.

The **Whole team** tab shows every subteam's shifts for the week. **Download PDF** there lists each shift and everyone attending, and marks any subteam that has not been published yet.

To change the shift times, edit `SHIFT_TIMES` in `lib/scheduler.js` and the times mentioned in `lib/importer.js` and `public/app.js`.

## Excel layout

On the **Import** tab, choose a first date and how many weeks to cover, then download the sheet. It has a column for each date and already lists everyone on the Students tab.

Your own sheet works too. It needs Name, Subteam and date columns; Email and Leader are optional, with up to two leaders per subteam. Head each date column with a date, day first: `21/12/2026`, `Mon 21 Dec` or a real Excel date. Days of the week on their own are not accepted.

Cells can say `4pm-8pm`, `8:30-12`, `after 4pm`, `all day`, or several times separated by commas. Blank means not free.

Importing replaces the dates in the file, including changes students made themselves, and keeps other dates, so each week can be imported on its own. Anyone who is not in the file is removed. Use the **Students** tab to see, edit or remove people without a spreadsheet.

Keep emails consistent between imports, or names if you do not use emails: that is how people are matched.

## Putting it online for free

Render runs the site and Turso keeps the data. `render.yaml` holds the Render settings.

1. **Turso:** create an account and a database, in a region close to Frankfurt. Copy its URL (starts `libsql://`) and create a token that can read and write and does not expire.
2. **GitHub:** put this folder in a **private** repository. `.gitignore` already leaves out the database, spreadsheets and backups.
3. **Render:** choose New, then Blueprint, and pick the repository. Paste the Turso URL and token when asked for `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`.
4. **First account:** open the service's Logs in Render and follow the link printed there. Anyone who can read the logs can use that link, so do this straight away.
5. **Domain:** add the address, such as `schedule.example.dev`, under the service's Custom Domains. Render shows the DNS record to add where the domain is registered.

The token gives full access to the data. Only ever paste it into Render.

On the free plan the site sleeps after 15 minutes without visitors, and the next visit takes about a minute.

## Backups

On the **Access** tab, captains and mentors can download a backup of availability and schedules, and restore it later. Accounts are not included. This is also how to move data from a copy on your own computer to the hosted one. Backups contain students' details, so keep them private.

## Emptying everything

**Empty everything** at the bottom of the **Access** tab deletes every student, all availability and schedules, invites, the sign-up link, and student and subteam leader accounts. Only mentors can use it, and they must enter their password. Captain and mentor accounts are kept. It cannot be undone, so download a backup first.

## Settings

All are optional on your own computer.

| Setting | Purpose |
| --- | --- |
| `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN` | Hosted database. Required on Render. |
| `DB_FILE` | Local database file, used when Turso is not set. Default `data/scheduler.db`. |
| `BASE_URL` | Fixed public address for links. Without it, links use the address you are visiting. |
| `PORT` | Port to listen on. Default 4613. Render sets this itself. |
| `TRUST_PROXY` | Set to `1` behind a proxy. Automatic on Render. |
| `SMTP_URL`, `MAIL_FROM` | Lets the site email invites itself. Without them, copy the link or use the "Write the email" button. Some free hosts block outgoing email. |
