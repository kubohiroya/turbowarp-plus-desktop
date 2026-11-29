#define WIN32_LEAN_AND_MEAN
#ifndef _WIN32_WINNT
#define _WIN32_WINNT 0x0A00
#endif
#include <windows.h>
#include <userenv.h>
#include <sddl.h>
#include <aclapi.h>
#include <shlobj.h>
#include <filesystem>
#include <string>
#include <vector>
#include <stdio.h>
using namespace std::string_literals;

// The shared profile has no network/COM capabilities. The token has only the fixed registryRead SID.
static const wchar_t *profile = L"TurboWarpPlus.StandardCompiler.v1";
static void check_at(bool ok, int line) {
  if (!ok) { fprintf(stderr, "SANDBOX_WINDOWS:%d:error=%lu\n", line, GetLastError()); throw 125; }
}
#define check(value) check_at((value), __LINE__)
static void close_handle(HANDLE &handle) {
  if (handle && handle != INVALID_HANDLE_VALUE) CloseHandle(handle);
  handle = nullptr;
}

struct RegistryCapability {
  PSID *groups = nullptr, *sids = nullptr;
  DWORD group_count = 0, sid_count = 0;
  SID_AND_ATTRIBUTES entry = {};
  void initialize() {
    using Derive = BOOL (WINAPI *)(LPCWSTR, PSID **, DWORD *, PSID **, DWORD *);
    auto derive = reinterpret_cast<Derive>(GetProcAddress(GetModuleHandleW(L"kernelbase.dll"), "DeriveCapabilitySidsFromName"));
    check(derive && derive(L"registryRead", &groups, &group_count, &sids, &sid_count));
    check(sid_count == 1 && IsValidSid(sids[0]));
    entry = {sids[0], SE_GROUP_ENABLED};
  }
  ~RegistryCapability() {
    if (groups) for (DWORD i = 0; i < group_count; ++i) LocalFree(groups[i]);
    if (sids) for (DWORD i = 0; i < sid_count; ++i) LocalFree(sids[i]);
    LocalFree(groups); LocalFree(sids);
  }
};

static void access(const std::wstring &file, PSID sid, DWORD rights, ACCESS_MODE mode, DWORD inherit) {
  PACL previous = nullptr, next = nullptr;
  PSECURITY_DESCRIPTOR descriptor = nullptr;
  check(GetNamedSecurityInfoW(file.c_str(), SE_FILE_OBJECT, DACL_SECURITY_INFORMATION,
    nullptr, nullptr, &previous, nullptr, &descriptor) == ERROR_SUCCESS);
  EXPLICIT_ACCESSW entry = {};
  entry.grfAccessPermissions = rights; entry.grfAccessMode = mode; entry.grfInheritance = inherit;
  entry.Trustee.TrusteeForm = TRUSTEE_IS_SID; entry.Trustee.TrusteeType = TRUSTEE_IS_USER;
  entry.Trustee.ptstrName = static_cast<LPWSTR>(sid);
  DWORD error = SetEntriesInAclW(1, &entry, previous, &next);
  if (error == ERROR_SUCCESS) error = SetNamedSecurityInfoW(const_cast<LPWSTR>(file.c_str()), SE_FILE_OBJECT,
    DACL_SECURITY_INFORMATION, nullptr, nullptr, next, nullptr);
  if (next) LocalFree(next);
  if (descriptor) LocalFree(descriptor);
  check(error == ERROR_SUCCESS);
}

static void readable_tree(const std::filesystem::path &root, PSID sid) {
  size_t entries = 0;
  check(!(GetFileAttributesW(root.c_str()) & FILE_ATTRIBUTE_REPARSE_POINT));
  access(root.wstring(), sid, FILE_GENERIC_READ | FILE_GENERIC_EXECUTE, SET_ACCESS, NO_INHERITANCE);
  for (const auto &item : std::filesystem::recursive_directory_iterator(root)) {
    check(++entries <= 8192 && !(GetFileAttributesW(item.path().c_str()) & FILE_ATTRIBUTE_REPARSE_POINT));
    check(item.is_directory() || item.is_regular_file());
    access(item.path().wstring(), sid, FILE_GENERIC_READ | FILE_GENERIC_EXECUTE, SET_ACCESS, NO_INHERITANCE);
  }
}

static std::wstring quote(const std::wstring &value) {
  check(value.find(L'"') == std::wstring::npos);
  return L"\"" + value + L"\"";
}

int wmain(int argc, wchar_t **argv) {
  PSID sid = nullptr;
  HANDLE job = nullptr, parent = nullptr, child = nullptr, thread = nullptr, input = nullptr, output = nullptr, error_output = nullptr, completion = nullptr;
  PPROC_THREAD_ATTRIBUTE_LIST attributes = nullptr;
  int result = 125;
  try {
    const bool probing = argc == 3 && std::wstring(argv[1]) == L"--probe";
    check(argc == 7 || probing);
    // Requiring the LPAC creation attribute is intentional. A regular-token fallback is never attempted.
    check(GetProcAddress(GetModuleHandleW(L"kernel32.dll"), "InitializeProcThreadAttributeList") != nullptr);
    // Windows needs LOCALAPPDATA while creating the lowbox. The fixed bootstrap removes it before loading the compiler.
    wchar_t windows[MAX_PATH]; check(GetWindowsDirectoryW(windows, MAX_PATH) > 0);
    PWSTR known_local_app_data = nullptr;
    check(SUCCEEDED(SHGetKnownFolderPath(FOLDERID_LocalAppData, 0, nullptr, &known_local_app_data)));
    std::wstring local_app_data = known_local_app_data;
    CoTaskMemFree(known_local_app_data);
    std::filesystem::path runtime = std::filesystem::canonical(argv[probing ? 2 : 1]);
    std::filesystem::path compiler = probing ? runtime.parent_path() : std::filesystem::canonical(argv[2]);
    std::filesystem::path worker = probing ? std::filesystem::path() : std::filesystem::canonical(argv[3]);
    check(runtime.is_absolute() && compiler.is_absolute() && (probing || worker.parent_path() == compiler));
    DWORD parent_pid = probing ? GetCurrentProcessId() : wcstoul(argv[4], nullptr, 10);
    check(parent_pid > 0);
    DWORD deadline_ms = probing ? 1500 : wcstoul(argv[5], nullptr, 10);
    size_t resident_limit = probing ? 256ULL * 1024 * 1024 : _wcstoui64(argv[6], nullptr, 10);
    check(deadline_ms >= 1 && deadline_ms <= 120000 && resident_limit >= 1024 * 1024 && resident_limit <= 512ULL * 1024 * 1024);
    parent = OpenProcess(SYNCHRONIZE, FALSE, parent_pid); check(parent != nullptr);
    HRESULT created = CreateAppContainerProfile(profile, profile, profile, nullptr, 0, &sid);
    if (created == HRESULT_FROM_WIN32(ERROR_ALREADY_EXISTS)) check(SUCCEEDED(DeriveAppContainerSidFromAppContainerName(profile, &sid)));
    else check(SUCCEEDED(created));
    LPWSTR sid_text = nullptr, private_folder = nullptr;
    check(ConvertSidToStringSidW(sid, &sid_text));
    HRESULT folder_result = GetAppContainerFolderPath(sid_text, &private_folder);
    LocalFree(sid_text); check(SUCCEEDED(folder_result));
    // The LPAC may read its own empty profile but must not acquire a writable private filesystem.
    access(private_folder, sid, 0, REVOKE_ACCESS, NO_INHERITANCE);
    access(private_folder, sid, FILE_GENERIC_WRITE | DELETE | WRITE_DAC | WRITE_OWNER | FILE_DELETE_CHILD,
      DENY_ACCESS, SUB_CONTAINERS_AND_OBJECTS_INHERIT);
    CoTaskMemFree(private_folder);
    if (!probing) readable_tree(compiler, sid);
    access(runtime.wstring(), sid, FILE_GENERIC_READ | FILE_GENERIC_EXECUTE, SET_ACCESS, NO_INHERITANCE);
    const wchar_t *support[] = {L"ffmpeg.dll", L"libEGL.dll", L"libGLESv2.dll", L"icudtl.dat", L"snapshot_blob.bin", L"v8_context_snapshot.bin"};
    for (const auto *file : support) {
      auto item = runtime.parent_path() / file;
      if (std::filesystem::exists(item)) {
        check(!(GetFileAttributesW(item.c_str()) & FILE_ATTRIBUTE_REPARSE_POINT));
        access(item.wstring(), sid, FILE_GENERIC_READ | FILE_GENERIC_EXECUTE, SET_ACCESS, NO_INHERITANCE);
      }
    }
    job = CreateJobObjectW(nullptr, nullptr); check(job != nullptr);
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits = {};
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_ACTIVE_PROCESS |
      JOB_OBJECT_LIMIT_PROCESS_MEMORY | JOB_OBJECT_LIMIT_PROCESS_TIME | JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION;
    limits.BasicLimitInformation.ActiveProcessLimit = 1;
    limits.BasicLimitInformation.PerProcessUserTimeLimit.QuadPart = 15LL * 10000000;
    limits.ProcessMemoryLimit = resident_limit;
    check(SetInformationJobObject(job, JobObjectExtendedLimitInformation, &limits, sizeof(limits)));
    completion = CreateIoCompletionPort(INVALID_HANDLE_VALUE, nullptr, 0, 1); check(completion != nullptr);
    JOBOBJECT_ASSOCIATE_COMPLETION_PORT association = {}; association.CompletionKey = job; association.CompletionPort = completion;
    check(SetInformationJobObject(job, JobObjectAssociateCompletionPortInformation, &association, sizeof(association)));
    // The broker supplies either NUL or its bounded, private diagnostic pipe for stderr.
    check(DuplicateHandle(GetCurrentProcess(), GetStdHandle(STD_ERROR_HANDLE), GetCurrentProcess(), &error_output, 0, TRUE, DUPLICATE_SAME_ACCESS));
    check(DuplicateHandle(GetCurrentProcess(), GetStdHandle(STD_INPUT_HANDLE), GetCurrentProcess(), &input, 0, TRUE, DUPLICATE_SAME_ACCESS));
    check(DuplicateHandle(GetCurrentProcess(), GetStdHandle(STD_OUTPUT_HANDLE), GetCurrentProcess(), &output, 0, TRUE, DUPLICATE_SAME_ACCESS));
    HANDLE handles[] = {input, output, error_output};
    SIZE_T size = 0;
    InitializeProcThreadAttributeList(nullptr, 4, 0, &size);
    attributes = static_cast<PPROC_THREAD_ATTRIBUTE_LIST>(HeapAlloc(GetProcessHeap(), 0, size));
    check(attributes && InitializeProcThreadAttributeList(attributes, 4, 0, &size));
    // Winsock initialization needs Windows registry catalogue access; this does not add a network capability.
    RegistryCapability registry; registry.initialize();
    SECURITY_CAPABILITIES capabilities = {}; capabilities.AppContainerSid = sid;
    capabilities.Capabilities = &registry.entry; capabilities.CapabilityCount = 1;
    DWORD lpac = PROCESS_CREATION_ALL_APPLICATION_PACKAGES_OPT_OUT;
    DWORD no_children = PROCESS_CREATION_CHILD_PROCESS_RESTRICTED;
    check(UpdateProcThreadAttribute(attributes, 0, PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES, &capabilities, sizeof(capabilities), nullptr, nullptr));
    check(UpdateProcThreadAttribute(attributes, 0, PROC_THREAD_ATTRIBUTE_ALL_APPLICATION_PACKAGES_POLICY, &lpac, sizeof(lpac), nullptr, nullptr));
    check(UpdateProcThreadAttribute(attributes, 0, PROC_THREAD_ATTRIBUTE_CHILD_PROCESS_POLICY, &no_children, sizeof(no_children), nullptr, nullptr));
    check(UpdateProcThreadAttribute(attributes, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, handles, sizeof(handles), nullptr, nullptr));
    STARTUPINFOEXW startup = {}; startup.StartupInfo.cb = sizeof(startup);
    startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    startup.StartupInfo.hStdInput = input; startup.StartupInfo.hStdOutput = output; startup.StartupInfo.hStdError = error_output;
    startup.lpAttributeList = attributes;
    PROCESS_INFORMATION process = {};
    // Availability requires the actual Electron runtime to start within the same fixed LPAC policy.
    const std::wstring cleanup = L"for(const key of ['LOCALAPPDATA','TEMP','TMP'])delete process.env[key];";
    const std::wstring bootstrap = cleanup + (probing ? L"process.stdout.write('READY\\n')" :
      L"import(require('node:url').pathToFileURL(process.argv[1]).href)");
    // The broker canonicalizes every path and rejects payload links. Avoid Node walking denied host ancestors again.
    std::wstring command = quote(runtime.wstring()) +
      L" --no-stdio-init --preserve-symlinks --preserve-symlinks-main --max-old-space-size=128 --eval " + quote(bootstrap);
    if (!probing) command += L" " + quote(worker.wstring());
    // The OS-only profile locator is removed before the compiler import. PATH, HOME, tokens and project paths are absent.
    std::wstring environment = L"ELECTRON_RUN_AS_NODE=1\0"s + L"LOCALAPPDATA=" + local_app_data + L"\0"s + L"RAYON_NUM_THREADS=2\0"s +
      L"SystemRoot=" + windows + L"\0"s + L"UV_THREADPOOL_SIZE=2\0\0"s;
    check(CreateProcessW(runtime.c_str(), command.data(), nullptr, nullptr, TRUE,
      CREATE_SUSPENDED | CREATE_NO_WINDOW | CREATE_UNICODE_ENVIRONMENT | EXTENDED_STARTUPINFO_PRESENT,
      environment.data(), compiler.c_str(), &startup.StartupInfo, &process));
    child = process.hProcess; thread = process.hThread;
    check(AssignProcessToJobObject(job, child));
    check(ResumeThread(thread) != static_cast<DWORD>(-1));
    close_handle(input); close_handle(output); close_handle(error_output); close_handle(thread);
    ULONGLONG started = GetTickCount64();
    for (;;) {
      DWORD message = 0; ULONG_PTR key = 0; LPOVERLAPPED process_message = nullptr;
      BOOL received = GetQueuedCompletionStatus(completion, &message, &key, &process_message, 20);
      if (received && (message == JOB_OBJECT_MSG_PROCESS_MEMORY_LIMIT || message == JOB_OBJECT_MSG_JOB_MEMORY_LIMIT)) {
        result = 123; break;
      }
      if (received && message == JOB_OBJECT_MSG_END_OF_PROCESS_TIME) { result = 124; break; }
      if (WaitForSingleObject(parent, 0) == WAIT_OBJECT_0) { result = 125; break; }
      if (GetTickCount64() - started >= deadline_ms) { result = 124; break; }
      if (WaitForSingleObject(child, 0) == WAIT_OBJECT_0) {
        DWORD exit_code = 125; check(GetExitCodeProcess(child, &exit_code)); result = static_cast<int>(exit_code); break;
      }
    }
  } catch (...) { result = 125; }
  // A suspended process which could not be assigned must also be terminated.
  if (child) { TerminateProcess(child, 125); WaitForSingleObject(child, 2000); }
  close_handle(job); close_handle(child); close_handle(thread); close_handle(parent);
  close_handle(input); close_handle(output); close_handle(error_output);
  close_handle(completion);
  if (attributes) { DeleteProcThreadAttributeList(attributes); HeapFree(GetProcessHeap(), 0, attributes); }
  if (sid) FreeSid(sid);
  return result;
}
