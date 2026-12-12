# Camel Draft: game server, ranking and monthly promotion

The game server lives inside the same backend, on the same port as the API (`PORT` in `.env`, for example 7000),
at `ws://localhost:7000/ws`. Start it the same way as before: `npm install` (once, it adds `ws`), then `npm run dev`.

## Files and where they go

backend/
- `server.js` (changed) starts the game server and the monthly promotion check
- `package.json` (changed) adds `ws` and the command `npm run promote`
- `.env` (add the new blocks from `.env.example`): `TURN_SECONDS`, `COUNTDOWN_SECONDS`, `DRAW_AFTER_MOVES`, `DRAW_ANSWER_SECONDS`, `LEAGUE_SIZE`, `LEAGUE_PROMOTE`, `LEAGUE_RELEGATE`, `PREVIEW_SECONDS` and the `EVENT_...` lines
- `scripts/promote.js` (new) runs the monthly promotion by hand
- `src/game/rules.js` (new) a copy of `frontend/js/game-rules.js`, used to check every move. Change both if you change the rules.
- `src/game/gameManager.js` (new) matchmaking, challenges, games, the 3-2-1 countdown and the 30-second clock
- `src/game/socket.js` (new) the WebSocket door
- `src/services/match.service.js` (new) saves finished matches and works out the ranking
- `src/services/promotion.service.js` (changed) the monthly result, medals and schedule
- `src/services/zones.js` (new) decides up / stay / eliminated for each ranked player
- `src/services/plan.js` (new) plans the whole month for everybody (needed because Division 3 has a fixed number of seats)
- `src/config/league.js` (new) reads the league sizes from `.env`; `src/config/events.js` (new) reads the event numbers
- `src/services/event.service.js`, `src/services/bracket.js`, `src/controllers/event.controller.js`, `src/routes/event.routes.js`, `src/services/profile.service.js` (new): events, knockout brackets, public profiles and history
- `scripts/create-event.js` (new): `npm run event:create`
- `src/controllers/leaderboard.controller.js`, `src/routes/leaderboard.routes.js` (new)
- `src/services/player.service.js`, `src/controllers/player.controller.js`, `src/utils/validate.js` (changed)

db/ (Supabase SQL Editor, in order): `005_division_rules_and_matches.sql`, `006_monthly_promotion.sql`, `007_zones_medals_draws.sql`, then `008_events.sql`

## Match rules
- A match starts with a 3, 2, 1 countdown. Nobody can move during it. When it ends, Blue's 30 seconds start.
- Every move must be made within 30 seconds, or that player loses. The clock restarts after each move.
- Division matches pair two online players of the SAME division. Friendly 1v1 matches (by player ID) never count for ranking.
- The server checks every move with the rules file, so nobody can cheat from the browser.

## Ranking (inside each division)
Only the player's LAST 10 division matches in their current division count.
Score = (wins + 2.5) / (matches + 5): the win rate where everyone starts with 5 pretend matches at 50%.
10 of 10 = 0.83, 8 of 10 = 0.70, 3 of 3 = 0.69, 1 of 1 = 0.58, 5 of 10 = 0.50, 0 of 10 = 0.17.
So a player with a few matches and a player with many are compared fairly, and one lucky win cannot take 1st place.
A tie goes to the lower average time per move, then more matches, then the older account.

## Monthly result (once a month, at the start of the month, UTC = Ghana time)
Players of each division are taken in ranking order (1st to last):
1. The first 20 move UP automatically (`auto_promote_top`).
2. Then, going down the ranking, players with enough wins in their last 10 matches (`wins_required`, wins do NOT have to be in a row) move UP,
   up to 50 of them (`promote_wins_slots`). Division 10 and 9: 3 wins, 8 and 7: 4 wins, 6 and 5: 5 wins, 4: 6 wins. Divisions 3, 2, 1 have no wins rule.
3. The next 50 players STAY (`stay_slots`).
4. Everybody else is ELIMINATED and moves DOWN one division. Division 10 is the bottom, so nobody drops out of it. Division 1 is the top: its first 20 and next 50 stay there.
The ranking page shows this live: each row is coloured (moves up / stays / eliminated) and "your" card says what will happen to you.
Everything is decided from the table as it is before anyone moves, so nobody moves two divisions in one month.
The log is saved in `promotions` (who, from, to, why: top_rank / wins / eliminated) and `promotion_runs` (a month is never run twice).

### Divisions 3, 2 and 1: ranked leagues (numbers in `.env`)
Each league has `LEAGUE_SIZE` players (200 at the start: the first 200 are Division 1, the next 200 Division 2, the next 200 Division 3).
- Division 3 and 2: the first `LEAGUE_PROMOTE` (50) move up; the next 100 stay; the last `LEAGUE_RELEGATE` (50, ranks 151 to 200) move down.
- Division 1: nobody moves up; the last 50 move down to Division 2.
- Division 3 seats freed by this month's moves are filled from Division 4. The number of Division 4 players who can move up is
  the number of free seats; the best ranked qualifiers (top 20, then those with 6 wins) go first and the rest stay.
- Players with no matches this month are not ranked, so they are not moved.
- Change `LEAGUE_SIZE=1000` (and the others) in `.env`, restart the server, and it is active.
- Until the leagues are full (at the start there is nobody in them), positions are counted from the real ranking:
  with only 30 players in Division 3, the first 50 means all 30 move up. Start `LEAGUE_PROMOTE` low (or check) while the game is new.

### Medals (no money)
Divisions are FREE to play. At the same moment the top 3 of EVERY division get a Gold, Silver or Bronze medal trophy for the month that just ended,
for example "Division 10 Gold Medal - December 2026" (given on 1 January 2027). They are saved in the `trophies` table (amount 0), so they show on the home page.
A medal is never given twice (`medal_key`).

The server checks every 10 minutes and runs the monthly result at the first check of a new month (even if it was off at midnight).
The first time the server starts it only writes a starting record, so installing in the middle of a month changes nobody's division.
To run it by hand: `npm run promote` (only if this month has not run) or `npm run promote -- --force` (for testing).
To change a number: `update divisions set promote_wins_slots = 50, stay_slots = 50, auto_promote_top = 20 where level = 10;`

## Draws
If 50 moves in a row pass with no capture (`DRAW_AFTER_MOVES` in `.env`), the server proposes a draw to both players and stops the move clock.
Both must accept (`draw_answer`). If either declines, or nobody answers in 15 seconds (`DRAW_ANSWER_SECONDS`), the game goes on and the count starts again.
After two declined offers, the next time is a COMPULSORY draw: nobody is asked, the game ends as a draw.
A draw is saved with no winner. It counts as a match played in the ranking, but not as a win. Every capture resets the count.

## Opponent preview and history
When an opponent is found (division search, accepted 1v1 challenge or an event match) both players first see the other's profile for `PREVIEW_SECONDS`:
name, player ID, division, ranking, trophies (medals and zone trophies) and the results of the last 5 matches. Then the 3, 2, 1 starts.
No phone number or email is ever sent. The 1v1 search on the home page shows the same profile before you press Challenge.
`GET /api/players/me/matches?page=1&limit=20` returns all of a player's matches, newest first, with totals (page `history.html`).

## Events (money is only here)
Tables (`008_events.sql`): `events` (including `number_of_zones`), `event_entries` (each player's zone and result), `event_matches` (the brackets).
`players.zone_trophies` counts a player's zone trophies. The home page shows it next to the other trophies.

**Sunday Special**: created by the server for every coming Sunday, starting at 12:00 Ghana time. Fee, zone size, zone prize and the gold/silver/bronze prizes come from `.env`
(`EVENT_FEE=5`, `EVENT_ZONE_SIZE=16`, `EVENT_ZONE_PRIZE=20`, `EVENT_PRIZE_GOLD/SILVER/BRONZE=50/30/20`). A change in `.env` reaches the next open event after a restart.
**Other events**: `npm run event:create -- "Independence Cup" "2027-03-06T15:00" --fee 10 --zone-prize 40 --gold 100 --silver 60 --bronze 40 --min 32`

How an event runs:
1. Players register on the Events page. The fee is taken from the wallet (a `stake` transaction). Leaving before the start refunds it.
2. At the start time: fewer than `EVENT_MIN_PLAYERS` registered = the event is cancelled and everyone is refunded. Otherwise players are shuffled into zones of `EVENT_ZONE_SIZE`
   (as even as possible; 160 players = 10 zones; the count is saved in `events.number_of_zones`).
3. Each zone is a knockout (16 > 8 > 4 > 2 > 1). With an odd number of players some get a bye. Players get a message and a "Join match" button when their match is ready.
4. A match starts when both players open it. If only one arrives within `EVENT_WAIT_MINUTES`, that player wins. If nobody arrives, a coin toss decides.
5. Event games have no draw offers. After 50 moves with no capture the player with more pieces wins (king = 3). If level, the game is replayed with the colours swapped,
   up to `EVENT_MAX_REPLAYS` times, then a coin toss.
6. Each zone winner is paid `EVENT_ZONE_PRIZE` and gets a zone trophy (`players.zone_trophies` + 1). Then the zone winners play a knockout with a bronze match:
   gold, silver and bronze are paid and get medal trophies. One zone only: its winner also wins gold.
Every payment has a unique reference, so nothing is paid twice, even if the server restarts. The server checks events every 10 seconds.
Event games are saved in `matches` with mode `event` and do not count for division rankings.

Money check before you go live: prizes are about `zones x 20 + 100`, fees are `players x 5`. With 160 players that is 300 paid out of 800 collected. With 32 players
(2 zones) it is 140 paid out of 160 collected, which leaves little. Raise `EVENT_MIN_PLAYERS` or the fee if you want a bigger margin.
Prize games may need a licence from the Gaming Commission of Ghana, and Paystack must approve this use of your account. Check both before real launch.

## Messages (JSON)
Page to server: `auth {token}` (first), `queue`, `cancel_queue`, `challenge {playerId}`, `cancel_challenge`,
`accept {challengeId}`, `decline {challengeId}`, `move {from:[r,c], path:[[r,c],...]}`, `draw_answer {accept}`, `resign`, `sync`, `event_join {matchId}`.
Server to page: `ready`, `queued`, `queue_cancelled`, `challenge_sent`, `challenge_received`, `challenge_ended`,
`state` (the whole game, with `previewMs`, `countdownMs`, `startsInMs`, `opponent` profile and `event`), `go` (countdown over), `move`, `draw_offer`, `draw_waiting`, `draw_declined`, `game_over` (result win / loss / draw), `error`,
`event_ready`, `event_waiting`, `event_opponent_here`, `event_update`.

## Not built yet
- Entry fees for division games do not exist on purpose: divisions are free.
- If the server restarts, games being played are lost (an event match goes back to "ready" and is played again).
- A player who drops a division starts with a clean record there (only matches played in the current division count).
