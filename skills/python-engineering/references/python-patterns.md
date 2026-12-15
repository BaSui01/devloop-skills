# Python Patterns and Counterexamples

## 1. Async Event-Loop Blocking

- **Buggy**: Calling `requests.get(url)` or `time.sleep(1)` inside a FastAPI `async def` endpoint stalls all concurrent coroutines on the worker loop.
- **Fixed**: Use `httpx.AsyncClient` with explicit timeouts and `await asyncio.sleep(...)`, or move unavoidable sync libraries to `def` route / `anyio.to_thread.run_sync`.

## 2. Subprocess & Shell Safety

- **Buggy**: `subprocess.run(f"tar -xf {archive}", shell=True)` allows command injection via filenames.
- **Fixed**: `subprocess.run(["tar", "-xf", str(archive)], shell=False, check=True, timeout=30)`.

## 3. Mutable Default Arguments & Exceptions

- **Buggy**: `def append_item(x, buf=[]): buf.append(x); return buf` leaks state across calls.
- **Fixed**: `def append_item(x, buf=None): items = list(buf) if buf is not None else []; items.append(x); return items`.

## 4. Pytest Fixture Isolation

- Use `tmp_path` and `monkeypatch` per test; verify both accepted payloads and validation rejections (`422` / `ValidationError`).
