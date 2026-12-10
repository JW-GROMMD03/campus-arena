"""Pure fixture-generation helpers (no I/O) - easy to unit test."""
import math

STAGE_BY_SIZE = {2: "FINAL", 4: "SF", 8: "QF", 16: "R16", 32: "R32", 64: "R64"}
STAGE_LABEL = {"LEAGUE": "League", "GROUP": "Group stage", "R64": "Round of 64", "R32": "Round of 32",
               "R16": "Round of 16", "QF": "Quarter-finals", "SF": "Semi-finals",
               "THIRD_PLACE": "Third-place play-off", "FINAL": "Final"}
KO_ORDER = {"R64": 0, "R32": 1, "R16": 2, "QF": 3, "SF": 4, "THIRD_PLACE": 5, "FINAL": 5}


def pow2_floor(n: int) -> int:
    return 1 << (max(1, n).bit_length() - 1)


def pow2_ceil(n: int) -> int:
    return 1 << (max(1, n) - 1).bit_length()


def round_robin(ids):
    """Circle method. Returns rounds; each round is a list of (home, away); odd counts get byes."""
    ids = list(ids)
    if len(ids) % 2:
        ids.append(None)
    n, rounds = len(ids), []
    for r in range(n - 1):
        pairs = []
        for i in range(n // 2):
            a, b = ids[i], ids[n - 1 - i]
            if a is None or b is None:
                continue
            pairs.append((a, b) if (i + r) % 2 == 0 else (b, a))  # alternate home/away
        rounds.append(pairs)
        ids = [ids[0], ids[-1]] + ids[1:-1]
    return rounds


def double_round_robin(ids):
    """Leg 1 then leg 2 with home/away reversed. Returns (leg1_rounds, leg2_rounds)."""
    first = round_robin(ids)
    return first, [[(b, a) for a, b in rnd] for rnd in first]


def snake_groups(sorted_ids, group_count):
    """Seeded draw: strongest teams are spread across groups (A,B,C,D,D,C,B,A,...)."""
    groups = [[] for _ in range(group_count)]
    for i, rid in enumerate(sorted_ids):
        lap, pos = divmod(i, group_count)
        groups[pos if lap % 2 == 0 else group_count - 1 - pos].append(rid)
    return groups


def group_name(i: int) -> str:
    return chr(65 + i)


def seed_order(size: int):
    """Standard bracket order so seeds 1 and 2 can only meet in the final."""
    order = [1]
    while len(order) < size:
        n = len(order) * 2
        order = [x for s in order for x in (s, n + 1 - s)]
    return order


def bracket_pairs(seeded_ids):
    """seeded_ids: best first. Returns list of (home, away|None) in bracket order (None = bye)."""
    size = pow2_ceil(len(seeded_ids))
    order = seed_order(size)
    get = lambda s: seeded_ids[s - 1] if s <= len(seeded_ids) else None
    return [(get(order[2 * i]), get(order[2 * i + 1])) for i in range(size // 2)]


def plan_groups(n_players: int, group_count: int, advance: int):
    """Clamp a requested group setup to something valid for n players. Returns (groups, advance) or None."""
    g = min(group_count, n_players // 2)
    if g < 2:
        return None
    g = pow2_floor(g)
    smallest = n_players // g
    adv = pow2_floor(max(1, min(advance, smallest)))
    if g * adv < 2:
        return None
    return g, adv