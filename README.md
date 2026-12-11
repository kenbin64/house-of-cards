# House Of Cards Challenge!

House Of Cards Challenge is a three-dimensional card-stacking game. Place one card per turn, set its orientation, facing, and tilt, and try to build a structure that can survive real-time physics.

## Play

- Start with four upright landscape cards arranged as a square base.
- Choose portrait, landscape, or flat orientation.
- Rotate the card to face X or Y, then set its tilt forward, level, or back.
- The preview stays physics-free until it is confirmed with a left click.
- After confirmation, cards remain live physics bodies. Move a placed card at your own risk.
- Only one flat support card can be placed on each card level.
- A card that settles without making another card fall earns one point. A placement that causes a fall earns no point.
- Two fallen card levels end a run.

## Players and modes

Play with one to four players. Solo play can include bots, which make varied choices and can take risky turns. The shared lobby also supports cooperative shared builds, competitive shared tables, separate build races, and friend invites by code.

## Files

- `index.html` contains the game page.
- `lobby.html` opens the shared lobby with the `house-of-cards` game setup.
- `game.js` handles turns, scores, placement controls, and game modes.
- `physics.js` renders the 3D table and simulates card movement and collisions.
- `game.css` contains the page layout and controls.
- `rules.json` describes the playable rules and lobby settings.
- `manifold.game.json` describes the game package and its runtime requirements.
- `assets/house-of-cards-promo.png` is the website promo artwork.

## Runtime

The game uses Three.js and Rapier 3D, loaded as browser modules. It is designed to run inside the shared KensGames or PlayButterflyFX game portal, which provides the lobby and scripts under `/js/` and `/fasttrack/`. Serve the portal over HTTP or HTTPS rather than opening `index.html` as a local file. Friend lobbies use the portal's multiplayer service.

On PlayButterflyFX, the game opens at `/house-of-cards/`. The play button leads to `/house-of-cards/lobby.html`, which forwards to the shared one-to-four-player lobby.
