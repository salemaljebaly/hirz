---
name: fix-bug
description: Use when something does not work as it should.
---

# Fix a bug

1. Repeat it, and read the real error. Do not guess from the code.
2. Write the test that fails because of it.
3. Find why, not only where. Look for the same mistake in the places beside it.
4. Fix it, and see the test pass. Then run what depends on it.
5. If it could lose, show or lock out a secret, say so first in the pull request.
