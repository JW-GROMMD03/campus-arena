"""Tiny tag-aware TTL cache. Reads are cached for seconds; every write invalidates by tag,
so data stays fresh while the database is shielded from repeated identical reads.
For multi-worker deployments swap the dict for Redis with the same interface."""
import copy
import threading
import time

_store: dict = {}
_lock = threading.Lock()
_MISS = object()


def get(key):
    with _lock:
        hit = _store.get(key)
        if hit and hit[0] > time.time():
            return copy.deepcopy(hit[1])
        _store.pop(key, None)
    return _MISS


def put(key, value, ttl, tags=()):
    with _lock:
        if len(_store) > 5000:
            now = time.time()
            for k in [k for k, v in _store.items() if v[0] < now]:
                _store.pop(k, None)
        _store[key] = (time.time() + ttl, copy.deepcopy(value), set(tags))


def remember(key, ttl, fn, tags=()):
    v = get(key)
    if v is not _MISS:
        return v
    v = fn()
    put(key, v, ttl, tags)
    return v


def invalidate(*tags):
    with _lock:
        for k in [k for k, v in _store.items() if v[2] & set(tags)]:
            _store.pop(k, None)
