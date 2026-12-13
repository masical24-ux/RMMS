/**
 * ============================================================================
 * PENGGILINGAN PADI MUBAROK MANAGEMENT SYSTEM (RMMS)
 * FILE: Auth.gs — Autentikasi SHA-256, Manajemen Sesi, & Role-Based Access
 * ============================================================================
 */

/**
 * Menghitung digest SHA-256 dengan salt (konsisten dengan Setup.gs).
 *
 * @param {string} plainText
 * @param {string} salt
 * @return {string}
 */
function computePasswordHash(plainText, salt) {
  const rawBytes = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    salt + ':' + plainText,
    Utilities.Charset.UTF_8
  );
  return rawBytes
    .map(function (byte) {
      const v = byte < 0 ? byte + 256 : byte;
      return ('0' + v.toString(16)).slice(-2);
    })
    .join('');
}

/**
 * Menghasilkan salt acak 16 karakter.
 *
 * @return {string}
 */
function generateUserSalt() {
  return Utilities.getUuid().replace(/-/g, '').substring(0, 16);
}

/**
 * Keamanan autentikasi: pembatasan percobaan per identitas login.
 * Cache bersifat sementara; batasan ini melindungi dari tebakan berulang,
 * bukan pengganti kebijakan keamanan akun dan kontrol akses Spreadsheet.
 */
function _authRateKey_(username) {
  const normalized = String(username || '').trim().toLowerCase();
  const digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, normalized, Utilities.Charset.UTF_8);
  return 'AUTH_FAIL_' + digest.map(function(b){ return ('0' + ((b + 256) % 256).toString(16)).slice(-2); }).join('').substring(0, 32);
}
function _authAssertNotLocked_(username) {
  const cache = CacheService.getScriptCache();
  const key = _authRateKey_(username);
  if (cache.get(key + '_LOCK')) throw new Error('Terlalu banyak percobaan login. Coba kembali setelah 15 menit.');
}
function _authRecordFailure_(username) {
  const lock = LockService.getScriptLock();
  lock.waitLock(5000);
  try {
    const cache = CacheService.getScriptCache();
    const key = _authRateKey_(username);
    const count = Number(cache.get(key) || 0) + 1;
    cache.put(key, String(count), 900);
    if (count >= 5) cache.put(key + '_LOCK', '1', 900);
  } finally { lock.releaseLock(); }
}
function _authClearFailures_(username) {
  const cache = CacheService.getScriptCache();
  const key = _authRateKey_(username);
  cache.remove(key);
  cache.remove(key + '_LOCK');
}
function _authCreateSession_(matchedUser) {
  const token = 'SES-' + Utilities.getUuid().replace(/-/g, '');
  const nowStr = nowDateTimeISO();
  const role = String(matchedUser.role).toUpperCase();
  const sessionPayload = {
    token: token, user_id: matchedUser.user_id, username: matchedUser.username,
    full_name: matchedUser.full_name, role: role, login_at: nowStr,
    permissions: RMMS_CONFIG.ROLE_PERMISSIONS[role] || []
  };
  CacheService.getScriptCache().put(token, JSON.stringify(sessionPayload), RMMS_CONFIG.SESSION_TTL_SECONDS);
  updateRecord(RMMS_CONFIG.SHEETS.USERS, matchedUser.user_id, { last_login: nowStr, updated_at: nowStr });
  writeAuditLog(sessionPayload, 'AUTH', 'LOGIN', matchedUser.user_id,
    'Pengguna ' + matchedUser.username + ' (' + role + ') berhasil login.', null, { role: role });
  return sessionPayload;
}
function _authFindActiveUser_(username) {
  const normalized = String(username || '').trim().toLowerCase();
  const users = getAllRecords(RMMS_CONFIG.SHEETS.USERS);
  for (let i = 0; i < users.length; i++) {
    if (String(users[i].username || '').trim().toLowerCase() === normalized) return users[i];
  }
  return null;
}
function _authGetPinPepper_() {
  const props = PropertiesService.getScriptProperties();
  let pepper = props.getProperty('RMMS_PIN_PEPPER_V1');
  if (!pepper) {
    pepper = Utilities.getUuid() + Utilities.getUuid() + Utilities.getUuid();
    props.setProperty('RMMS_PIN_PEPPER_V1', pepper);
  }
  return pepper;
}
function _authPinHash_(userId, pin, salt) {
  const bytes = Utilities.computeHmacSha256Signature('RMMS_PIN_V1|' + userId + '|' + salt + '|' + pin, _authGetPinPepper_());
  return bytes.map(function(b){ return ('0' + ((b + 256) % 256).toString(16)).slice(-2); }).join('');
}
function _authConstantTimeEqual_(a, b) {
  a = String(a || ''); b = String(b || '');
  let diff = a.length ^ b.length;
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

/**
 * Melakukan autentikasi username & password dan menerbitkan token sesi.
 *
 * @param {Object} credentials { username, password }
 * @return {Object}
 */
function loginUser(credentials) {
  const usernameInput = credentials && credentials.username ? String(credentials.username).trim().toLowerCase() : '';
  try {
    if (!credentials || !usernameInput || credentials.password === undefined || credentials.password === '') {
      return apiError('Username dan password wajib diisi.');
    }
    _authAssertNotLocked_(usernameInput);
    const matchedUser = _authFindActiveUser_(usernameInput);
    if (!matchedUser || String(matchedUser.status).toUpperCase() !== 'ACTIVE') {
      _authRecordFailure_(usernameInput);
      return apiError('Username atau password tidak valid.');
    }
    const expectedHash = String(matchedUser.password_hash || '').trim();
    const salt = String(matchedUser.salt || '').trim();
    const computedHash = computePasswordHash(String(credentials.password), salt);
    if (!_authConstantTimeEqual_(computedHash, expectedHash)) {
      _authRecordFailure_(usernameInput);
      return apiError('Username atau password tidak valid.');
    }
    _authClearFailures_(usernameInput);
    const sessionPayload = _authCreateSession_(matchedUser);
    return apiSuccess('Login berhasil. Selamat datang, ' + matchedUser.full_name + '!', sessionPayload);
  } catch (err) { return apiError('Gagal memproses login: ' + err.message); }
}

/** Login dengan PIN yang sebelumnya diaktifkan pengguna. */
function loginWithPin(credentials) {
  const username = credentials && credentials.username ? String(credentials.username).trim().toLowerCase() : '';
  try {
    const pin = credentials && credentials.pin !== undefined ? String(credentials.pin) : '';
    if (!username || !/^\d{6}$/.test(pin)) return apiError('Username dan PIN 6 digit wajib diisi.');
    _authAssertNotLocked_(username);
    const user = _authFindActiveUser_(username);
    if (!user || String(user.status).toUpperCase() !== 'ACTIVE' || !user.pin_hash || !user.pin_salt) {
      _authRecordFailure_(username);
      return apiError('Username atau PIN tidak valid. Jika belum pernah mengaktifkan PIN, gunakan login password terlebih dahulu.');
    }
    const actual = _authPinHash_(user.user_id, pin, String(user.pin_salt));
    if (!_authConstantTimeEqual_(actual, String(user.pin_hash))) {
      _authRecordFailure_(username);
      return apiError('Username atau PIN tidak valid.');
    }
    _authClearFailures_(username);
    const session = _authCreateSession_(user);
    writeAuditLog(session, 'AUTH', 'PIN_LOGIN', user.user_id, 'Login menggunakan PIN.');
    return apiSuccess('Login PIN berhasil. Selamat datang, ' + user.full_name + '!', session);
  } catch (err) { return apiError('Gagal memproses login PIN: ' + err.message); }
}

/** Mengaktifkan/mengganti PIN sendiri setelah verifikasi password akun. */
function setOwnPin(payload, userContext) {
  try {
    if (!userContext || !userContext.user_id) throw new Error('Sesi pengguna tidak valid.');
    const currentPassword = payload && payload.current_password !== undefined ? String(payload.current_password) : '';
    const pin = payload && payload.pin !== undefined ? String(payload.pin) : '';
    const confirmPin = payload && payload.confirm_pin !== undefined ? String(payload.confirm_pin) : '';
    if (!/^\d{6}$/.test(pin)) throw new Error('PIN harus tepat 6 angka.');
    if (pin !== confirmPin) throw new Error('Konfirmasi PIN tidak sama.');
    const user = getRecordById(RMMS_CONFIG.SHEETS.USERS, userContext.user_id);
    if (!user || String(user.status).toUpperCase() !== 'ACTIVE') throw new Error('Akun tidak aktif atau tidak ditemukan.');
    const expected = computePasswordHash(currentPassword, String(user.salt || ''));
    if (!currentPassword || !_authConstantTimeEqual_(expected, String(user.password_hash || ''))) {
      throw new Error('Password saat ini tidak benar.');
    }
    const pinSalt = generateUserSalt() + generateUserSalt();
    const pinHash = _authPinHash_(user.user_id, pin, pinSalt);
    updateRecord(RMMS_CONFIG.SHEETS.USERS, user.user_id, {
      pin_hash: pinHash, pin_salt: pinSalt, pin_updated_at: nowDateTimeISO(), updated_at: nowDateTimeISO()
    });
    writeAuditLog(userContext, 'AUTH', 'PIN_SET', user.user_id, 'Pengguna mengaktifkan atau mengganti PIN login.');
    return apiSuccess('PIN login berhasil diaktifkan/diperbarui.');
  } catch (err) { return apiError(err.message); }
}

/** Menonaktifkan PIN login milik akun sendiri setelah verifikasi password. */
function removeOwnPin(payload, userContext) {
  try {
    const user = getRecordById(RMMS_CONFIG.SHEETS.USERS, userContext && userContext.user_id);
    const password = payload && payload.current_password !== undefined ? String(payload.current_password) : '';
    if (!user || !password || !_authConstantTimeEqual_(computePasswordHash(password, String(user.salt || '')), String(user.password_hash || ''))) {
      throw new Error('Password saat ini tidak benar.');
    }
    updateRecord(RMMS_CONFIG.SHEETS.USERS, user.user_id, { pin_hash: '', pin_salt: '', pin_updated_at: '', updated_at: nowDateTimeISO() });
    writeAuditLog(userContext, 'AUTH', 'PIN_REMOVE', user.user_id, 'Pengguna menonaktifkan PIN login.');
    return apiSuccess('PIN login berhasil dinonaktifkan.');
  } catch (err) { return apiError(err.message); }
}

/**
 * Memvalidasi token sesi dari frontend dan mengembalikan konteks user aktif.
 *
 * @param {string} token
 * @return {Object} Konteks user aktif
 */
function requireAuth(token) {
  if (!token) {
    throw new Error('Sesi tidak ditemukan. Silakan login terlebih dahulu.');
  }
  const cache = CacheService.getScriptCache();
  const raw = cache.get(String(token).trim());
  if (!raw) {
    throw new Error('Sesi login Anda telah berakhir. Silakan login kembali.');
  }
  const session = JSON.parse(raw);
  // Perpanjang masa aktif sesi (sliding expiration)
  cache.put(String(token).trim(), raw, RMMS_CONFIG.SESSION_TTL_SECONDS);
  return session;
}

/**
 * Memeriksa apakah role user memiliki izin aksi tertentu.
 *
 * @param {Object} userContext
 * @param {string} permissionCode
 */
function requirePermission(userContext, permissionCode) {
  if (!userContext || !userContext.role) {
    throw new Error('Otorisasi gagal: Konteks pengguna tidak valid.');
  }
  const role = String(userContext.role).toUpperCase();
  const allowed = RMMS_CONFIG.ROLE_PERMISSIONS[role] || [];
  if (allowed.indexOf('*') !== -1 || allowed.indexOf(permissionCode) !== -1) {
    return true;
  }
  throw new Error('Akses ditolak: Role "' + role + '" tidak memiliki izin "' + permissionCode + '".');
}

/**
 * Menghapus sesi aktif pengguna (logout).
 *
 * @param {string} token
 * @return {Object}
 */
function logoutUser(token) {
  try {
    if (token) {
      const cache = CacheService.getScriptCache();
      const raw = cache.get(String(token).trim());
      if (raw) {
        const session = JSON.parse(raw);
        writeAuditLog(session, 'AUTH', 'LOGOUT', session.user_id, 'Pengguna logout dari sistem.');
      }
      cache.remove(String(token).trim());
    }
    return apiSuccess('Logout berhasil.');
  } catch (err) {
    return apiError(err.message);
  }
}

/**
 * Mengambil daftar pengguna (tanpa mengekspos password_hash dan salt ke frontend).
 *
 * @param {Object} userContext
 * @return {Object}
 */
function getUsersList(userContext) {
  try {
    requirePermission(userContext, 'USER_VIEW');
    const records = getAllRecords(RMMS_CONFIG.SHEETS.USERS);
    const safeList = records.map(function (u) {
      return {
        user_id: u.user_id,
        username: u.username,
        full_name: u.full_name,
        role: u.role,
        status: u.status,
        last_login: u.last_login,
        created_at: u.created_at
      };
    });
    return apiSuccess('Daftar pengguna berhasil dimuat.', safeList);
  } catch (err) {
    return apiError(err.message);
  }
}

/**
 * Menambah atau memperbarui pengguna sistem (khusus ADMIN / OWNER).
 *
 * @param {Object} payload
 * @param {Object} userContext
 * @return {Object}
 */
function saveUserAccount(payload, userContext) {
  return executeWithLock(function () {
    requirePermission(userContext, 'USER_MANAGE');
    if (!payload.username || !payload.full_name || !payload.role) {
      throw new Error('Username, nama lengkap, dan role wajib diisi.');
    }

    const role = String(payload.role).toUpperCase();
    if (!RMMS_CONFIG.ROLE_PERMISSIONS[role]) {
      throw new Error('Role tidak valid. Pilih ADMIN, OWNER, KASIR, atau OPERATOR_PRODUKSI.');
    }

    const nowStr = nowDateTimeISO();
    const users = getAllRecords(RMMS_CONFIG.SHEETS.USERS);

    if (payload.user_id) {
      const existing = getRecordById(RMMS_CONFIG.SHEETS.USERS, payload.user_id);
      if (!existing) throw new Error('User ID tidak ditemukan.');

      const updates = {
        full_name: sanitizeText(payload.full_name),
        role: role,
        status: payload.status ? String(payload.status).toUpperCase() : existing.status,
        updated_at: nowStr
      };

      if (payload.password && String(payload.password).length >= 6) {
        const newSalt = generateUserSalt();
        updates.salt = newSalt;
        updates.password_hash = computePasswordHash(String(payload.password), newSalt);
      }

      const updated = updateRecord(RMMS_CONFIG.SHEETS.USERS, payload.user_id, updates);
      writeAuditLog(userContext, 'USERS', 'UPDATE', payload.user_id, 'Memperbarui akun pengguna ' + existing.username);
      return apiSuccess('Data pengguna berhasil diperbarui.', {
        user_id: updated.user_id,
        username: updated.username,
        full_name: updated.full_name,
        role: updated.role,
        status: updated.status
      });
    } else {
      if (!payload.password || String(payload.password).length < 6) {
        throw new Error('Password wajib diisi minimal 6 karakter untuk pengguna baru.');
      }
      const usernameClean = String(payload.username).trim().toLowerCase();
      const duplicate = users.some(function (u) {
        return String(u.username).trim().toLowerCase() === usernameClean;
      });
      if (duplicate) {
        throw new Error('Username "' + usernameClean + '" sudah digunakan.');
      }

      const newUserId = 'USR-' + ('000' + (users.length + 1)).slice(-3);
      const salt = generateUserSalt();
      const hash = computePasswordHash(String(payload.password), salt);

      const newRecord = {
        user_id: newUserId,
        username: usernameClean,
        full_name: sanitizeText(payload.full_name),
        password_hash: hash,
        salt: salt,
        role: role,
        status: 'ACTIVE',
        last_login: '',
        created_at: nowStr,
        updated_at: nowStr
      };

      insertRecord(RMMS_CONFIG.SHEETS.USERS, newRecord);
      writeAuditLog(userContext, 'USERS', 'CREATE', newUserId, 'Menambahkan pengguna baru ' + usernameClean + ' (' + role + ')');
      return apiSuccess('Pengguna baru berhasil ditambahkan.', {
        user_id: newUserId,
        username: usernameClean,
        full_name: newRecord.full_name,
        role: role,
        status: 'ACTIVE'
      });
    }
  });
}
