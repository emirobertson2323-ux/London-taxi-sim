# Project Team — London Taxi Simulator

## Roles

### Daniel — Game Developer (Lead)
- Owns the game design: driving feel, fare and rating balance, ride requests, passenger dialogue.
- Writes the core game code (game loop, car control, HUD, fares, rating, dialogue).
- Makes the placeholder art (car, avatars, UI icons) and the generated sound effects.
- Tests his own builds for bugs, balance and performance before passing them to QA.
- Has the final say on scope and priorities, and signs off each release.

### Rafael — Programming
- Helps shape the code architecture and module boundaries (map, navigation, voice, audio, fares).
- Owns the API integrations: Google Maps JavaScript API (Directions, Roads), ElevenLabs text-to-speech, and the Web Speech API fallback.
- Handles performance work: route caching, request limits, audio caching, frame rate.
- Reviews Daniel's code for structure and keeps integration code clean and commented.

### John — QA Testing
- Writes and maintains the test cases: driving, routing, fares, ratings, voice switching, dialogue, UK and international routes.
- Tests every build for bugs, balance and performance before handover.
- Files clear bug reports with steps to reproduce, expected and actual results, and severity.
- Re-tests fixes and gives the final QA go-ahead.

## How we work together
1. **Plan:** Daniel breaks a feature into tasks and decides who builds what.
2. **Build:** Daniel writes the gameplay and Rafael writes the API and architecture pieces, on separate feature branches.
3. **Review:** each change is reviewed by the other developer before merging.
4. **Self-test:** whoever wrote a change checks that it runs cleanly (`node --check`, local server load, quick play).
5. **QA:** John runs the test cases on the merged build and reports bugs.
6. **Fix and re-test:** Daniel and Rafael fix the bugs and John re-tests them.
7. **Handover:** a build is released only when John signs off QA and Daniel signs off the release.

## Who owns which files
| Area | Owner | Backup |
|---|---|---|
| Gameplay, HUD, fares, rating, dialogue | Daniel | Rafael |
| Art and sound placeholders | Daniel | — |
| Maps, directions, ElevenLabs, speech | Rafael | Daniel |
| Performance and caching | Rafael | Daniel |
| Test cases and bug tracking | John | Daniel |
