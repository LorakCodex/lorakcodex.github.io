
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
        id: source
        continue-on-error: true
        run: node scripts/kim-audit.js

      - name: Run KIM dialogue path audit
        id: path
        continue-on-error: true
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
        id: browser
        continue-on-error: true
        run: node scripts/kim-browser-audit.js

      - name: Report combined audit result
        if: always()
        env:
          SOURCE_RESULT: ${{ steps.source.outcome }}
          PATH_RESULT: ${{ steps.path.outcome }}
          BROWSER_RESULT: ${{ steps.browser.outcome }}
        run: |
          echo "KIM AUDIT RESULTS"
          echo "Source audit: $SOURCE_RESULT"
          echo "Path audit: $PATH_RESULT"
          echo "Browser audit: $BROWSER_RESULT"

          if [ "$SOURCE_RESULT" != "success" ] || \
             [ "$PATH_RESULT" != "success" ] || \
             [ "$BROWSER_RESULT" != "success" ]; then
            echo "One or more KIM audits failed."
            exit 1
          fi

          echo "All KIM audits passed."
