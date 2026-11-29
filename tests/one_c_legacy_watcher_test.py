from pathlib import Path
import sys
from types import SimpleNamespace
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "integrations/one-c"))
import legacy_watcher as guard
import native_connection as native


class Missing(Exception):
    hresult = -2147024894


class TaskService:
    def __init__(self, task=None, error=None):
        self.task, self.error, self.calls = task, error, []
    def Connect(self): self.calls.append("scheduler-connect")
    def GetFolder(self, path):
        self.calls.append(("folder", path))
        return self
    def GetTask(self, name):
        self.calls.append(("task", name))
        if self.error: raise self.error
        return self.task


class LegacyWatcherTests(unittest.TestCase):
    def test_absent_or_disabled_known_task_is_safe_without_inspecting_actions_or_changing_tasks(self):
        for service in [TaskService(error=Missing()), TaskService(SimpleNamespace(Enabled=False, State=1))]:
            status = guard.assert_legacy_watcher_retired(lambda: guard.legacy_task_status(service))
            self.assertFalse(status["enabled"])
            self.assertFalse(status["running"])
            self.assertEqual(service.calls, ["scheduler-connect", ("folder", "\\"), ("task", "Wirehouse-OneC-Exchange")])

    def test_enabled_disabled_but_running_and_unknown_status_fail_closed(self):
        for task in [SimpleNamespace(Enabled=True, State=3), SimpleNamespace(Enabled=False, State=4), SimpleNamespace(Enabled=False, State=0)]:
            with self.assertRaises(guard.LegacyWatcherError):
                guard.assert_legacy_watcher_retired(lambda: guard.legacy_task_status(TaskService(task)))
        with self.assertRaisesRegex(guard.LegacyWatcherError, "STATUS_UNAVAILABLE") as error:
            guard.legacy_task_status(TaskService(error=RuntimeError("Token=never-echo-this")))
        self.assertNotIn("never-echo-this", str(error.exception))

    def test_guard_precedes_any_1c_attach_or_connect_even_with_no_native_process(self):
        class Client:
            def Dispatch(self, name): raise AssertionError("No native COM may start")
            def GetActiveObject(self, name): raise AssertionError("No native attach may start")
        for mode in ["attach", "batch"]:
            with self.assertRaisesRegex(native.NativeConnectionError, "LEGACY_ONE_C_WATCHER_MUST_BE_RETIRED"):
                native.connect_native("File=D:/Copy;", mode, client=Client(), process_list=lambda: [], session_id=1, legacy_task_probe=lambda: {"exists": True, "enabled": True, "running": False})

    def test_batch_rechecks_legacy_task_immediately_before_connect(self):
        states = iter([{"exists": False, "enabled": False, "running": False}, {"exists": True, "enabled": True, "running": False}])
        class Client:
            def Dispatch(self, name): raise AssertionError("Task changed; no native COM may start")
        with self.assertRaisesRegex(native.NativeConnectionError, "LEGACY_ONE_C_WATCHER_MUST_BE_RETIRED"):
            native.connect_native("File=D:/Copy;", "batch", client=Client(), process_list=lambda: [], session_id=1, legacy_task_probe=lambda: next(states))


if __name__ == "__main__":
    unittest.main()
