"""Read-only retirement guard for the known, unsafe pre-0.4 scheduled watcher.

Never disables/stops a task or process. Never reads action arguments, private
env files, credentials or unrelated task definitions. Schedule.Service is the
Windows Task Scheduler API, not a 1C connection.
"""
import json

LEGACY_TASK_NAME = "Wirehouse-OneC-Exchange"


class LegacyWatcherError(RuntimeError):
    pass


def _missing_task(error):
    codes = [getattr(error, "hresult", None)]
    details = getattr(error, "excepinfo", None)
    if isinstance(details, tuple) and len(details) > 5:
        codes.append(details[5])
    return any(isinstance(code, int) and (code & 0xFFFFFFFF) == 0x80070002 for code in codes)


def legacy_task_status(service=None):
    try:
        if service is None:
            from win32com.client import Dispatch
            service = Dispatch("Schedule.Service")
        service.Connect()
        folder = service.GetFolder("\\")
        try:
            task = folder.GetTask(LEGACY_TASK_NAME)
        except Exception as error:
            if _missing_task(error):
                return {"exists": False, "enabled": False, "running": False}
            raise
        enabled, state = task.Enabled, task.State
        if type(enabled) is not bool or type(state) is not int or state not in range(1, 5):
            raise LegacyWatcherError("LEGACY_ONE_C_WATCHER_STATUS_UNKNOWN")
        return {"exists": True, "enabled": enabled, "running": state == 4}
    except LegacyWatcherError:
        raise
    except Exception:
        raise LegacyWatcherError("LEGACY_ONE_C_WATCHER_STATUS_UNAVAILABLE") from None


def assert_legacy_watcher_retired(probe=None):
    try:
        status = (probe or legacy_task_status)()
    except LegacyWatcherError:
        raise
    except Exception:
        raise LegacyWatcherError("LEGACY_ONE_C_WATCHER_STATUS_UNAVAILABLE") from None
    if not isinstance(status, dict) or any(type(status.get(key)) is not bool for key in ["exists", "enabled", "running"]):
        raise LegacyWatcherError("LEGACY_ONE_C_WATCHER_STATUS_UNKNOWN")
    if status["enabled"] or status["running"]:
        raise LegacyWatcherError("LEGACY_ONE_C_WATCHER_MUST_BE_RETIRED")
    return status


if __name__ == "__main__":
    try:
        status = assert_legacy_watcher_retired()
        print(json.dumps({"status": "ready", "task": LEGACY_TASK_NAME, **status, "nativeCalls": 0, "taskChanges": 0}))
    except LegacyWatcherError as error:
        print(json.dumps({"status": "blocked", "code": str(error), "nativeCalls": 0, "taskChanges": 0}))
        raise SystemExit(1)
