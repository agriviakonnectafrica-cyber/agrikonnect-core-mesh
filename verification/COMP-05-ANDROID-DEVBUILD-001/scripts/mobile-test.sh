cd ~/coremesh-run && git pull -q && echo "commit $(git log --oneline -1 | cut -c1-60)"
(cd packages/offline-core && npm test > /tmp/oc.log 2>&1; echo "offline-core unit exit=$? $(grep -E '^# (pass|fail) ' /tmp/oc.log | tr '\n' ' ')")
cd apps/core-com-01/apps/Mobile
npm ci --no-audit --no-fund --ignore-scripts > /tmp/m-ci.log 2>&1 || { echo "ci KO"; tail -5 /tmp/m-ci.log; }
ls -la node_modules/@agrikonnect/ 2>&1 | tail -1
npx tsc --noEmit > /tmp/m-tsc.log 2>&1; echo "typecheck exit=$?"; head -20 /tmp/m-tsc.log
npm test > /tmp/m-test.log 2>&1; echo "test exit=$? $(grep -E '^# (pass|fail) ' /tmp/m-test.log | tr '\n' ' ')"; grep -E "^not ok" -A12 /tmp/m-test.log | head -40
