from datetime import date, datetime
from zoneinfo import ZoneInfo

from .config import settings

TZ = ZoneInfo(settings.app_tz)


def now() -> datetime:
    return datetime.now(TZ)


def today() -> date:
    return now().date()
