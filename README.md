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

The first time it starts, it prints a link. Open it to create the first captain account. After that, everyone joins through invite links made on the **Access** tab.

Run the tests with `npm test`.

## Who can do what

| Role | Access |
| --- | --- |
| Captain, Mentor | Everything: all subteams, Excel import, invites, roles |
| Subteam leader | Sets criteria, builds and publishes for their own subteam only |
| Student | Sees the published schedule for their own subteam only |

Leaders and students choose their subteam from a list when they join. Captains and mentors can change anyone's role or subteam later. Being a "Subteam leader" account is separate from being the leader in the spreadsheet, which is whose availability the schedule follows.

## How shifts are chosen

1. A shift is only placed when the subteam leader is free for all of it. If that leaves fewer days than requested, fewer are scheduled and the page says so.
2. Each date gets at most one shift per subteam.
3. Of the remaining combinations, it picks the one that gives the most different students at least one shift, then the one with the highest total attendance, then the earliest in the week.

A student counts only if they are free for the whole shift. Someone in two subteams is not booked into overlapping shifts; leading one subteam comes before attending another.

## Excel layout

Download the template from the **Availability** tab. It needs Name, Subteam and day columns; Email and Leader are optional. Cells can say `3:30pm-6pm`, `3:30-6`, `after 4pm`, `all day`, or several times separated by commas. Blank means not free. A column headed with a date (day first, `21/12/2026`) replaces that weekday's column for that date.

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
