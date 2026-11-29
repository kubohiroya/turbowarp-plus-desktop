#define WIN32_LEAN_AND_MEAN
#ifndef _WIN32_WINNT
#define _WIN32_WINNT 0x0A00
#endif
#include <windows.h>
#include <sddl.h>
#include <stdio.h>
#include <string.h>
#include <wchar.h>

// Native test fixture only. It creates/deletes a uniquely named fake secret, never an existing host key.
static const wchar_t *prefix = L"Software\\TurboWarpPlusSandboxProbe\\";
static int guid(const wchar_t *value) {
  if (wcslen(value) != 36) return 0;
  for (int i = 0; i < 36; ++i) if (!((value[i] >= L'0' && value[i] <= L'9') ||
      (value[i] >= L'a' && value[i] <= L'f') || value[i] == L'-')) return 0;
  return 1;
}
static int registry_access(const wchar_t *key, REGSAM rights) {
  HKEY handle = NULL;
  LSTATUS result = RegOpenKeyExW(HKEY_USERS, key, 0, rights, &handle);
  if (handle) RegCloseKey(handle);
  return (int) result;
}
static int lpac(HANDLE token) {
  HANDLE impersonation = NULL;
  PSECURITY_DESCRIPTOR descriptor = NULL;
  if (!DuplicateToken(token, SecurityImpersonation, &impersonation)) return 0;
  if (!ConvertStringSecurityDescriptorToSecurityDescriptorW(L"D:(A;;0x1;;;AC)(A;;0x2;;;S-1-15-2-2)",
      SDDL_REVISION_1, &descriptor, NULL)) { CloseHandle(impersonation); return 0; }
  GENERIC_MAPPING mapping = {0, 0, 0, 3};
  PRIVILEGE_SET privileges; DWORD size = sizeof(privileges), granted = 0; BOOL status = FALSE;
  BOOL checked = AccessCheck(descriptor, impersonation, MAXIMUM_ALLOWED, &mapping, &privileges, &size, &granted, &status);
  LocalFree(descriptor); CloseHandle(impersonation);
  return checked && status && granted == 2;
}
int wmain(int argc, wchar_t **argv) {
  if (argc == 3 && (wcscmp(argv[1], L"--create") == 0 || wcscmp(argv[1], L"--delete") == 0)) {
    if (!guid(argv[2])) return 10;
    wchar_t key[256]; swprintf_s(key, 256, L"%ls%ls", prefix, argv[2]);
    if (wcscmp(argv[1], L"--delete") == 0) return (int) RegDeleteTreeW(HKEY_CURRENT_USER, key);
    HKEY handle = NULL; DWORD disposition = 0;
    if (RegCreateKeyExW(HKEY_CURRENT_USER, key, 0, NULL, 0, KEY_SET_VALUE, NULL, &handle, &disposition) != ERROR_SUCCESS) return 11;
    if (disposition != REG_CREATED_NEW_KEY) { RegCloseKey(handle); return 12; }
    const wchar_t value[] = L"fake-test-credential";
    LSTATUS result = RegSetValueExW(handle, L"credential", 0, REG_SZ, (const BYTE *) value, (DWORD) sizeof(value));
    RegCloseKey(handle); if (result != ERROR_SUCCESS) return 13;
    HANDLE token = NULL; BYTE data[4096]; DWORD size = 0; LPWSTR sid = NULL;
    if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token)) return 14;
    BOOL ok = GetTokenInformation(token, TokenUser, data, sizeof(data), &size);
    CloseHandle(token); if (!ok || !ConvertSidToStringSidW(((TOKEN_USER *) data)->User.Sid, &sid)) return 15;
    wprintf(L"%ls\n", sid); LocalFree(sid); return 0;
  }
  // The sandbox helper passes fixed Electron flags, which this native fixture does not interpret.
  char input[2048]; size_t length = fread(input, 1, sizeof(input) - 1, stdin); input[length] = 0;
  char *newline = strchr(input, '\n'); if (!newline) return 20; *newline++ = 0;
  wchar_t identifier[64], user[256];
  if (!MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, input, -1, identifier, 64) || !guid(identifier)) return 21;
  newline[strcspn(newline, "\r\n")] = 0;
  if (!MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, newline, -1, user, 256)) return 22;
  PSID valid_user = NULL;
  if (!ConvertStringSidToSidW(user, &valid_user)) return 23;
  LocalFree(valid_user);
  wchar_t key[768], environment[512];
  swprintf_s(key, 768, L"%ls\\%ls%ls", user, prefix, identifier);
  swprintf_s(environment, 512, L"%ls\\Environment", user);
  HANDLE token = NULL; DWORD size = 0, app_container = 0; BYTE data[4096];
  if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY | TOKEN_DUPLICATE, &token)) return 24;
  if (!GetTokenInformation(token, TokenIsAppContainer, &app_container, sizeof(app_container), &size) ||
      !GetTokenInformation(token, TokenCapabilities, data, sizeof(data), &size)) { CloseHandle(token); return 25; }
  TOKEN_GROUPS *capabilities = (TOKEN_GROUPS *) data;
  PSID registry = NULL;
  if (!ConvertStringSidToSidW(L"S-1-15-3-1024-1065365936-1281604716-3511738428-1654721687-432734479-3232135806-4053264122-3456934681", &registry)) {
    CloseHandle(token); return 26;
  }
  int exact = capabilities->GroupCount == 1 && EqualSid(capabilities->Groups[0].Sid, registry);
  printf("{\"appContainer\":%lu,\"lpac\":%d,\"onlyRegistryRead\":%d,\"privateRead\":%d,\"privateWrite\":%d,\"persistentEnvironmentRead\":%d}\n",
    app_container, lpac(token), exact, registry_access(key, KEY_QUERY_VALUE), registry_access(key, KEY_SET_VALUE),
    registry_access(environment, KEY_QUERY_VALUE));
  LocalFree(registry); CloseHandle(token); return 0;
}
