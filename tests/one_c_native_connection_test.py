import importlib.util
from pathlib import Path
import sys
import unittest

SOURCE = Path(__file__).resolve().parents[1] / "integrations/one-c/native_connection.py"
sys.path.insert(0, str(SOURCE.parent))
SPEC = importlib.util.spec_from_file_location("native_connection_under_test", SOURCE)
MODULE = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = MODULE
SPEC.loader.exec_module(MODULE)


def connect(*args, **kwargs):
    kwargs.setdefault("legacy_task_probe", lambda: {"exists": False, "enabled": False, "running": False})
    return MODULE.connect_native(*args, **kwargs)


class App:
    def __init__(self, connection):
        self.connection = connection
    def InfoBaseConnectionString(self):
        return self.connection
    def Quit(self):
        raise AssertionError("An attached client must never be closed")


class Client:
    def __init__(self, app=None, failure=None):
        self.app, self.failure, self.calls = app, failure, []
    def GetActiveObject(self, progid):
        self.calls.append(("attach", progid))
        if self.failure:
            raise self.failure
        return self.app
    def Dispatch(self, progid):
        self.calls.append(("dispatch", progid))
        return self
    def Connect(self, connection):
        self.calls.append(("connect",))
        if self.failure:
            raise self.failure
        return self.app


class NativeConnectionPolicyTests(unittest.TestCase):
    def test_file_identity_normalizes_windows_paths_without_credentials(self):
        self.assertEqual(MODULE.normalize_infobase_identity('File="D:/Bases/Arenda/";Usr="name";Pwd="secret;still-secret";'), ("file", "d:\\bases\\arenda"))
        self.assertEqual(MODULE.normalize_infobase_identity('Srvr="HOST:1541";Ref="Arenda";Pwd="secret";'), ("server", "host:1541", "arenda"))

    def test_missing_or_ambiguous_identity_is_rejected(self):
        for value in ["", "Pwd=secret;", "File=relative;", "File=D:relative;", "File=D:/A;File=D:/B;", "File=D:/A;Srvr=server;Ref=db;", 'File="unclosed;']:
            with self.subTest(value=value), self.assertRaises(MODULE.NativeConnectionError):
                MODULE.normalize_infobase_identity(value)

    def test_attach_is_only_get_active_object_and_never_quits(self):
        client = Client(App('File="D:/Bases/Arenda";Usr=actual;Pwd=hidden;'))
        handle = connect('File="d:\\bases\\arenda\\";', client=client)
        self.assertTrue(handle.attached)
        handle.close()
        self.assertEqual(client.calls, [("attach", "V83.Application")])
        self.assertTrue(handle.closed)

    def test_unavailable_or_wrong_rot_has_no_fresh_connection_fallback(self):
        for client in [Client(failure=RuntimeError("secret-password")), Client(App("File=D:/Wrong;"))]:
            with self.assertRaises(MODULE.NativeConnectionError) as error:
                connect("File=D:/Expected;", client=client)
            self.assertNotIn("secret-password", str(error.exception))
            self.assertEqual(client.calls, [("attach", "V83.Application")])

    def test_batch_blocks_any_interactive_base_in_same_session(self):
        for image in ["1cv8.exe", "1cv8c.exe", "1cv8t.exe", "C:\\Program Files\\1cv8.exe"]:
            client = Client(App("File=D:/Expected;"))
            with self.assertRaisesRegex(MODULE.NativeConnectionError, "INTERACTIVE_SESSION_EXISTS"):
                connect("File=D:/Expected;", mode="batch", client=client, session_id=2, process_list=lambda: [{"name": image, "sessionId": 2}])
            self.assertEqual(client.calls, [])

    def test_unknown_native_process_session_and_enumerator_failure_fail_closed(self):
        for processes in [[{"name": "1cv8.exe", "sessionId": None}], None]:
            client = Client()
            with self.assertRaises(MODULE.NativeConnectionError):
                connect("File=D:/Expected;", mode="batch", client=client, session_id=2, process_list=lambda: processes)
            self.assertEqual(client.calls, [])

    def test_batch_rechecks_before_connect_and_only_uses_connector(self):
        client = Client(App("File=D:/Expected;"))
        lists = iter([[], [{"name": "1cv8.exe", "sessionId": 2}]])
        with self.assertRaises(MODULE.NativeConnectionError):
            connect("File=D:/Expected;", mode="batch", client=client, session_id=2, process_list=lambda: next(lists))
        self.assertEqual(client.calls, [])
        client = Client(App("File=D:/Expected;"))
        handle = connect("File=D:/Expected;", mode="batch", client=client, session_id=2, process_list=lambda: [{"name": "1cv8.exe", "sessionId": 3}])
        self.assertFalse(handle.attached)
        self.assertEqual(client.calls, [("dispatch", "V83.COMConnector"), ("connect",)])

    def test_batch_connect_failure_is_sanitized(self):
        client = Client(failure=RuntimeError("Pwd=never-log-this"))
        with self.assertRaisesRegex(MODULE.NativeConnectionError, "NATIVE_BATCH_CONNECTION_FAILED") as error:
            connect("File=D:/Expected;Pwd=never-log-this;", mode="batch", client=client, session_id=2, process_list=lambda: [])
        self.assertNotIn("never-log-this", str(error.exception))


if __name__ == "__main__":
    unittest.main()
