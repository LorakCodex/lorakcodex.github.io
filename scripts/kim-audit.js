
name: KIM Dialogue Audit

on:
  schedule:
    - cron: "17 5 * * *"

  workflow_dispatch:

  push:
    branches:
      - main
    paths:
      - "kim.js"
      - "kim/**"
      - "scripts/kim-audit.js"
      - "scripts/kim-browser-audit.js"
      - "scripts/kim-path-audit.js"
      - ".github/workflows/kim-audit.yml"

permissions:
  contents: read

jobs:
  audit:
    name: Check KIM dialogue and browser display
    runs-on: ubuntu-latest

    steps:
      - name: Check out repository
        uses: actions/checkout@v4

      - name: Set up Node.js
        uses: actions/setup-node@v4
        with:
          node-version: 20

      - name: Run KIM dialogue source audit
        run: node scripts/kim-audit.js

      - name: Run KIM dialogue path audit
        run: node scripts/kim-path-audit.js

      - name: Install Playwright
        run: |
          npm install --no-save --package-lock=false playwright
          npx playwright install --with-deps chromium

      - name: Start local website
        run: |
          python3 -m http.server 4173 --bind 127.0.0.1 > /tmp/kim-http.log 2>&1 &
          for i in {1..30}; do
            if curl --silent --fail http://127.0.0.1:4173/ > /dev/null; then
              echo "Website server is ready."
              break
            fi
            sleep 1
          done
          curl --fail http://127.0.0.1:4173/ > /dev/null

      - name: Run KIM browser display audit
        run: node scripts/kim-browser-audit.js
