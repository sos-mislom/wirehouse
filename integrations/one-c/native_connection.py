"""Fail-closed 1C attachment. Importing this module never starts a native client.

Only the native session owner may call connect_native. Mock tests demonstrate
policy, not whether a particular 1C thin/thick client exposes a usable ROT entry.
"""
from dataclasses import dataclass
import ctypes
from ctypes import wintypes
import ntpath
import os
import re


class NativeConnectionError(RuntimeError):
    pass


def _connection_fields(value):
    if not isinstance(value, str) or not value.strip():
        raise NativeConnectionError("NATIVE_CONNECTION_IDENTITY_REQUIRED")
    parts, current, quoted, index = [], [], False, 0
    while index < len(value):
        char = value[index]
        if char == '"':
            if quoted and index + 1 < len(value) and value[index + 1] == '"':
                current.extend(['"', '"'])
                index += 2
                continue
            quoted = not quoted
        if char == ";" and not quoted:
            parts.append("".join(current))
            current = []
        else:
            current.append(char)
        index += 1
    if quoted:
        raise NativeConnectionError("NATIVE_CONNECTION_IDENTITY_INVALID")
    parts.append("".join(current))
    result = {}
    for part in parts:
        if not part.strip():
            continue
        key, separator, text = part.partition("=")
        if not separator:
            raise NativeConnectionError("NATIVE_CONNECTION_IDENTITY_INVALID")
        key, text = key.strip().casefold(), text.strip()
        if key in result:
            raise NativeConnectionError("NATIVE_CONNECTION_IDENTITY_AMBIGUOUS")
        if text.startswith('"') and text.endswith('"'):
            text = text[1:-1].replace('""', '"')
        elif '"' in text:
            raise NativeConnectionError("NATIVE_CONNECTION_IDENTITY_INVALID")
        result[key] = text
    return result


def normalize_infobase_identity(connection_string):
    fields = _connection_fields(connection_string)
    if fields.get("file"):
        if fields.get("srvr") or fields.get("ref"):
            raise NativeConnectionError("NATIVE_CONNECTION_IDENTITY_AMBIGUOUS")
        target = fields["file"].replace("/", "\\")
        if not ntpath.isabs(target) or not ntpath.splitdrive(target)[0] or re.match(r"^[A-Za-z]:[^\\]", target):
            raise NativeConnectionError("NATIVE_CONNECTION_PATH_MUST_BE_ABSOLUTE")
        return ("file", ntpath.normcase(ntpath.normpath(target)).rstrip("\\"))
    if fields.get("srvr") and fields.get("ref"):
        return ("server", fields["srvr"].strip().casefold(), fields["ref"].strip().casefold())
    raise NativeConnectionError("NATIVE_CONNECTION_IDENTITY_REQUIRED")


def validate_infobase_connection(application, expected_connection_string):
    expected = normalize_infobase_identity(expected_connection_string)
    try:
        actual = normalize_infobase_identity(application.InfoBaseConnectionString())
    except Exception:
        raise NativeConnectionError("NATIVE_ATTACHED_IDENTITY_UNAVAILABLE") from None
    if actual != expected:
        raise NativeConnectionError("NATIVE_ATTACHED_INFOBASE_MISMATCH")
    return True


def current_windows_session_id():
    if os.name != "nt":
        raise NativeConnectionError("NATIVE_PROCESS_GUARD_WINDOWS_REQUIRED")
    value = wintypes.DWORD()
    if not ctypes.windll.kernel32.ProcessIdToSessionId(os.getpid(), ctypes.byref(value)):
        raise NativeConnectionError("NATIVE_SESSION_ID_UNAVAILABLE")
    return value.value


def list_windows_processes():
    """Read process image names/session IDs without spawning shell or 1C."""
    if os.name != "nt":
        raise NativeConnectionError("NATIVE_PROCESS_GUARD_WINDOWS_REQUIRED")

    class ProcessEntry(ctypes.Structure):
        _fields_ = [("dwSize", wintypes.DWORD), ("cntUsage", wintypes.DWORD), ("th32ProcessID", wintypes.DWORD), ("th32DefaultHeapID", ctypes.c_size_t), ("th32ModuleID", wintypes.DWORD), ("cntThreads", wintypes.DWORD), ("th32ParentProcessID", wintypes.DWORD), ("pcPriClassBase", wintypes.LONG), ("dwFlags", wintypes.DWORD), ("szExeFile", wintypes.WCHAR * 260)]

    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CreateToolhelp32Snapshot.argtypes = [wintypes.DWORD, wintypes.DWORD]
    kernel.CreateToolhelp32Snapshot.restype = wintypes.HANDLE
    kernel.Process32FirstW.argtypes = [wintypes.HANDLE, ctypes.POINTER(ProcessEntry)]
    kernel.Process32FirstW.restype = wintypes.BOOL
    kernel.Process32NextW.argtypes = [wintypes.HANDLE, ctypes.POINTER(ProcessEntry)]
    kernel.Process32NextW.restype = wintypes.BOOL
    kernel.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel.ProcessIdToSessionId.argtypes = [wintypes.DWORD, ctypes.POINTER(wintypes.DWORD)]
    snapshot = kernel.CreateToolhelp32Snapshot(2, 0)
    if snapshot in (None, ctypes.c_void_p(-1).value):
        raise NativeConnectionError("NATIVE_PROCESS_LIST_UNAVAILABLE")
    result = []
    try:
        entry = ProcessEntry()
        entry.dwSize = ctypes.sizeof(entry)
        found = kernel.Process32FirstW(snapshot, ctypes.byref(entry))
        if not found:
            raise NativeConnectionError("NATIVE_PROCESS_LIST_UNAVAILABLE")
        while found:
            session = wintypes.DWORD()
            session_known = bool(kernel.ProcessIdToSessionId(entry.th32ProcessID, ctypes.byref(session)))
            result.append({"pid": entry.th32ProcessID, "name": entry.szExeFile, "sessionId": session.value if session_known else None})
            found = kernel.Process32NextW(snapshot, ctypes.byref(entry))
        if ctypes.get_last_error() != 18:  # ERROR_NO_MORE_FILES, not a partial enumeration
            raise NativeConnectionError("NATIVE_PROCESS_LIST_INCOMPLETE")
    finally:
        kernel.CloseHandle(snapshot)
    return result


def assert_batch_session_available(processes, session_id):
    if not isinstance(session_id, int) or isinstance(session_id, bool) or session_id < 0:
        raise NativeConnectionError("NATIVE_SESSION_ID_UNAVAILABLE")
    if not isinstance(processes, (list, tuple)):
        raise NativeConnectionError("NATIVE_PROCESS_LIST_UNAVAILABLE")
    for process in processes:
        name = ntpath.basename(str(process.get("name", ""))).casefold()
        if name in {"1cv8.exe", "1cv8c.exe", "1cv8t.exe"}:
            if process.get("sessionId") is None:
                raise NativeConnectionError("NATIVE_INTERACTIVE_SESSION_UNKNOWN")
            if process["sessionId"] == session_id:
                raise NativeConnectionError("NATIVE_INTERACTIVE_SESSION_EXISTS")


@dataclass
class ConnectionHandle:
    application: object
    attached: bool
    closed: bool = False

    def close(self):
        # Releasing our reference must never close an interactive user's client.
        self.application = None
        self.closed = True

    def __enter__(self):
        return self.application

    def __exit__(self, *_):
        self.close()


def connect_native(expected_connection_string, mode="attach", *, client=None, process_list=None, session_id=None, legacy_task_probe=None):
    normalize_infobase_identity(expected_connection_string)
    if mode not in {"attach", "batch"}:
        raise NativeConnectionError("NATIVE_CONNECTION_MODE_INVALID")
    from legacy_watcher import assert_legacy_watcher_retired, LegacyWatcherError
    try:
        assert_legacy_watcher_retired(legacy_task_probe)
    except LegacyWatcherError as error:
        raise NativeConnectionError(str(error)) from None
    if client is None:
        try:
            import win32com.client as client
        except Exception:
            raise NativeConnectionError("NATIVE_COM_CLIENT_UNAVAILABLE") from None
    if mode == "attach":
        try:
            application = client.GetActiveObject("V83.Application")
        except Exception:
            raise NativeConnectionError("NATIVE_ATTACH_UNAVAILABLE_NO_FALLBACK") from None
        validate_infobase_connection(application, expected_connection_string)
        return ConnectionHandle(application=application, attached=True)

    session = current_windows_session_id() if session_id is None else session_id
    list_processes = list_windows_processes if process_list is None else process_list
    try:
        assert_batch_session_available(list_processes(), session)
        # Recheck immediately before the only permitted fresh native connection.
        assert_legacy_watcher_retired(legacy_task_probe)
        assert_batch_session_available(list_processes(), session)
    except LegacyWatcherError as error:
        raise NativeConnectionError(str(error)) from None
    except NativeConnectionError:
        raise
    except Exception:
        raise NativeConnectionError("NATIVE_PROCESS_GUARD_UNAVAILABLE") from None
    try:
        connector = client.Dispatch("V83.COMConnector")
        application = connector.Connect(expected_connection_string)
    except Exception:
        raise NativeConnectionError("NATIVE_BATCH_CONNECTION_FAILED") from None
    validate_infobase_connection(application, expected_connection_string)
    return ConnectionHandle(application=application, attached=False)
