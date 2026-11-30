export type PhpDriver = 'mysql' | 'sqlite' | 'pgsql';

export interface PhpProjectFile {
  path: string;
  language: 'php' | 'sql' | 'json' | 'markdown' | 'env' | 'css' | 'yaml' | 'docker';
  description: string;
  content: string;
}

export function getPhpProjectFiles(driver: PhpDriver = 'mysql'): PhpProjectFile[] {
  const dsnExample =
    driver === 'mysql'
      ? 'mysql:host=127.0.0.1;port=3306;dbname=basecore_db;charset=utf8mb4'
      : driver === 'pgsql'
        ? 'pgsql:host=127.0.0.1;port=5432;dbname=basecore_db'
        : 'sqlite:database/basecore.sqlite';

  const schemaSql =
    driver === 'sqlite'
      ? `-- BaseCore PHP - Esquema SQLite 3
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS roles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  description TEXT DEFAULT '',
  is_system INTEGER NOT NULL DEFAULT 0,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS permissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  description TEXT DEFAULT ''
);

CREATE TABLE IF NOT EXISTS role_permissions (
  role_id INTEGER NOT NULL,
  permission_id INTEGER NOT NULL,
  PRIMARY KEY (role_id, permission_id),
  FOREIGN KEY (role_id) REFERENCES roles(id) ON DELETE CASCADE,
  FOREIGN KEY (permission_id) REFERENCES permissions(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  full_name TEXT NOT NULL,
  username TEXT UNIQUE NULL,
  email TEXT UNIQUE NULL,
  password_hash TEXT NOT NULL,
  role_id INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'pending', 'suspended')),
  last_login_at DATETIME NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (role_id) REFERENCES roles(id)
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NULL,
  user_email TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT NOT NULL,
  details TEXT DEFAULT '',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

INSERT OR IGNORE INTO roles (id, name, slug, description, is_system) VALUES
  (1, 'Administrador', 'administrador', 'Acceso completo al sistema, usuarios, permisos y base de datos.', 1),
  (2, 'Editor de Datos', 'editor', 'Lectura y escritura de registros en tablas de negocio.', 1),
  (3, 'Gestor de Usuarios', 'gestor-usuarios', 'Alta, edición y control de cuentas de usuario.', 1),
  (4, 'Visor', 'visor', 'Acceso de solo lectura a tablas autorizadas.', 1);

INSERT OR IGNORE INTO permissions (id, code, name, category, description) VALUES
  (1, 'db.read', 'Ver tablas y registros', 'Base de Datos', 'Consultar el contenido de las tablas de la base de datos.'),
  (2, 'db.write', 'Modificar registros', 'Base de Datos', 'Insertar, editar y eliminar filas en tablas permitidas.'),
  (3, 'db.schema', 'Administrar esquema', 'Base de Datos', 'Crear nuevas tablas y columnas.'),
  (4, 'db.sql', 'Consultas SQL', 'Base de Datos', 'Ejecutar consultas SELECT en la consola SQL.'),
  (5, 'users.view', 'Ver usuarios', 'Usuarios', 'Listar cuentas registradas y sus roles.'),
  (6, 'users.create', 'Registrar usuarios', 'Usuarios', 'Dar de alta nuevas cuentas manualmente.'),
  (7, 'users.edit', 'Editar usuarios', 'Usuarios', 'Cambiar rol o estado (activo/suspendido).'),
  (8, 'users.delete', 'Eliminar usuarios', 'Usuarios', 'Dar de baja cuentas de usuario.'),
  (9, 'roles.manage', 'Administrar permisos', 'Seguridad', 'Crear roles y configurar la matriz de permisos.'),
  (10, 'audit.view', 'Ver auditoría', 'Seguridad', 'Consultar el historial de eventos de seguridad.');

INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
SELECT 1, id FROM permissions;

INSERT OR IGNORE INTO role_permissions (role_id, permission_id) VALUES
  (2, 1), (2, 2), (2, 4),
  (3, 5), (3, 6), (3, 7),
  (4, 1);`
      : driver === 'pgsql'
        ? `-- BaseCore PHP - Esquema PostgreSQL 15+
CREATE TABLE IF NOT EXISTS roles (
  id SERIAL PRIMARY KEY,
  name VARCHAR(80) NOT NULL,
  slug VARCHAR(80) NOT NULL UNIQUE,
  description TEXT DEFAULT '',
  is_system BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS permissions (
  id SERIAL PRIMARY KEY,
  code VARCHAR(80) NOT NULL UNIQUE,
  name VARCHAR(120) NOT NULL,
  category VARCHAR(60) NOT NULL,
  description TEXT DEFAULT ''
);

CREATE TABLE IF NOT EXISTS role_permissions (
  role_id INT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission_id INT NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
  PRIMARY KEY (role_id, permission_id)
);

CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  full_name VARCHAR(120) NOT NULL,
  username VARCHAR(60) UNIQUE NULL,
  email VARCHAR(160) UNIQUE NULL,
  password_hash TEXT NOT NULL,
  role_id INT NOT NULL REFERENCES roles(id),
  status VARCHAR(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'pending', 'suspended')),
  last_login_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id SERIAL PRIMARY KEY,
  user_id INT NULL,
  user_email VARCHAR(160) NOT NULL,
  action VARCHAR(80) NOT NULL,
  target VARCHAR(120) NOT NULL,
  details TEXT DEFAULT '',
  created_at TIMESTAMPTZ DEFAULT NOW()
);

INSERT INTO roles (name, slug, description, is_system) VALUES
  ('Administrador', 'administrador', 'Acceso completo al sistema, usuarios y base de datos.', TRUE),
  ('Editor de Datos', 'editor', 'Lectura y escritura de registros en tablas de negocio.', TRUE),
  ('Gestor de Usuarios', 'gestor-usuarios', 'Alta, edición y control de cuentas de usuario.', TRUE),
  ('Visor', 'visor', 'Acceso de solo lectura a tablas autorizadas.', TRUE)
ON CONFLICT (slug) DO NOTHING;`
        : `-- BaseCore PHP - Esquema MySQL 8.0 / MariaDB 10.6+
CREATE DATABASE IF NOT EXISTS basecore_db CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE basecore_db;

CREATE TABLE IF NOT EXISTS roles (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(80) NOT NULL,
  slug VARCHAR(80) NOT NULL UNIQUE,
  description VARCHAR(255) DEFAULT '',
  is_system TINYINT(1) NOT NULL DEFAULT 0,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS permissions (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(80) NOT NULL UNIQUE,
  name VARCHAR(120) NOT NULL,
  category VARCHAR(60) NOT NULL,
  description VARCHAR(255) DEFAULT ''
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS role_permissions (
  role_id INT UNSIGNED NOT NULL,
  permission_id INT UNSIGNED NOT NULL,
  PRIMARY KEY (role_id, permission_id),
  CONSTRAINT fk_rp_role FOREIGN KEY (role_id) REFERENCES roles(id) ON DELETE CASCADE,
  CONSTRAINT fk_rp_perm FOREIGN KEY (permission_id) REFERENCES permissions(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS users (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  full_name VARCHAR(120) NOT NULL,
  username VARCHAR(60) UNIQUE NULL,
  email VARCHAR(160) UNIQUE NULL,
  password_hash VARCHAR(255) NOT NULL,
  role_id INT UNSIGNED NOT NULL,
  status ENUM('active', 'pending', 'suspended') NOT NULL DEFAULT 'active',
  last_login_at TIMESTAMP NULL DEFAULT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_users_role FOREIGN KEY (role_id) REFERENCES roles(id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS audit_logs (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id INT UNSIGNED NULL,
  user_email VARCHAR(160) NOT NULL,
  action VARCHAR(80) NOT NULL,
  target VARCHAR(120) NOT NULL,
  details TEXT,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_audit_created (created_at)
) ENGINE=InnoDB;

INSERT IGNORE INTO roles (id, name, slug, description, is_system) VALUES
  (1, 'Administrador', 'administrador', 'Acceso completo al sistema, usuarios, permisos y base de datos.', 1),
  (2, 'Editor de Datos', 'editor', 'Lectura y escritura de registros en tablas de negocio.', 1),
  (3, 'Gestor de Usuarios', 'gestor-usuarios', 'Alta, edición y control de cuentas de usuario.', 1),
  (4, 'Visor', 'visor', 'Acceso de solo lectura a tablas autorizadas.', 1);

INSERT IGNORE INTO permissions (id, code, name, category, description) VALUES
  (1, 'db.read', 'Ver tablas y registros', 'Base de Datos', 'Consultar el contenido de las tablas de la base de datos.'),
  (2, 'db.write', 'Modificar registros', 'Base de Datos', 'Insertar, editar y eliminar filas en tablas permitidas.'),
  (3, 'db.schema', 'Administrar esquema', 'Base de Datos', 'Crear nuevas tablas y columnas.'),
  (4, 'db.sql', 'Consultas SQL', 'Base de Datos', 'Ejecutar consultas SELECT en la consola SQL.'),
  (5, 'users.view', 'Ver usuarios', 'Usuarios', 'Listar cuentas registradas y sus roles.'),
  (6, 'users.create', 'Registrar usuarios', 'Usuarios', 'Dar de alta nuevas cuentas manualmente.'),
  (7, 'users.edit', 'Editar usuarios', 'Usuarios', 'Cambiar rol o estado (activo/suspendido).'),
  (8, 'users.delete', 'Eliminar usuarios', 'Usuarios', 'Dar de baja cuentas de usuario.'),
  (9, 'roles.manage', 'Administrar permisos', 'Seguridad', 'Crear roles y configurar la matriz de permisos.'),
  (10, 'audit.view', 'Ver auditoría', 'Seguridad', 'Consultar el historial de eventos de seguridad.');

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT 1, id FROM permissions;

INSERT IGNORE INTO role_permissions (role_id, permission_id) VALUES
  (2, 1), (2, 2), (2, 4),
  (3, 5), (3, 6), (3, 7),
  (4, 1);`;

  return [
    {
      path: 'composer.json',
      language: 'json',
      description: 'Configuración PSR-4 y requisitos PHP 8.2+ con extensiones PDO y JSON.',
      content: JSON.stringify(
        {
          name: 'basecore/php-db-admin',
          description: 'Sistema PHP seguro para administración de base de datos, usuarios y permisos RBAC.',
          type: 'project',
          require: {
            php: '>=8.2',
            'ext-pdo': '*',
            'ext-json': '*',
          },
          autoload: {
            'psr-4': {
              'BaseCore\\': 'src/',
            },
          },
          scripts: {
            serve: 'php -S 127.0.0.1:8000 -t public',
          },
        },
        null,
        2
      ),
    },
    {
      path: '.env.example',
      language: 'env',
      description: 'Variables de entorno para conexión PDO y parámetros de sesión segura.',
      content: `APP_ENV=production
APP_URL=http://localhost:8000
DB_DRIVER=${driver}
DB_DSN="${dsnExample}"
DB_USER=root
DB_PASS=
SESSION_LIFETIME=3600
REGISTRATION_MODE=open
`,
    },
    {
      path: 'database/schema.sql',
      language: 'sql',
      description: `Esquema relacional completo (${driver.toUpperCase()}) para roles, permisos, usuarios, auditoría y datos.`,
      content: schemaSql,
    },
    {
      path: 'src/Config/Database.php',
      language: 'php',
      description: 'Singleton PDO multiplataforma (Windows, macOS, Linux) compatible con MySQL, PostgreSQL y SQLite.',
      content: `<?php
declare(strict_types=1);

namespace BaseCore\\Config;

use PDO;
use PDOException;
use RuntimeException;

final class Database
{
    private static ?PDO $instance = null;

    private function __construct() {}

    public static function connection(): PDO
    {
        if (self::$instance !== null) {
            return self::$instance;
        }

        $rootDir = dirname(__DIR__, 2);
        $defaultSqlitePath = $rootDir . DIRECTORY_SEPARATOR . 'database' . DIRECTORY_SEPARATOR . 'basecore.sqlite';
        $envDsn = getenv('DB_DSN') ?: ($_ENV['DB_DSN'] ?? '');
        $dsn = $envDsn !== '' ? $envDsn : ${driver === 'sqlite' ? "'sqlite:' . $defaultSqlitePath" : `'${dsnExample}'`};

        if (str_starts_with($dsn, 'sqlite:') && $dsn !== 'sqlite::memory:') {
            $rawPath = substr($dsn, 7);
            if ($rawPath !== '' && !preg_match('/^(?:[a-zA-Z]:[\\\\\\/]|\\/)/', $rawPath)) {
                $rawPath = $rootDir . DIRECTORY_SEPARATOR . str_replace(['/', '\\\\'], DIRECTORY_SEPARATOR, $rawPath);
                $dsn = 'sqlite:' . $rawPath;
            }
            $dir = dirname($rawPath);
            if ($dir !== '' && !is_dir($dir)) {
                mkdir($dir, 0750, true);
            }
        }

        $user = getenv('DB_USER') ?: ($_ENV['DB_USER'] ?? null);
        $pass = getenv('DB_PASS') ?: ($_ENV['DB_PASS'] ?? null);

        try {
            $pdo = new PDO($dsn, $user ?: null, $pass ?: null, [
                PDO::ATTR_ERRMODE            => PDO::ERRMODE_EXCEPTION,
                PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
                PDO::ATTR_EMULATE_PREPARES   => false,
            ]);
            if (self::driverFromPdo($pdo) === 'sqlite') {
                $pdo->exec('PRAGMA foreign_keys = ON');
            }
        } catch (PDOException $e) {
            error_log('Database connection failure: ' . $e->getMessage());
            throw new RuntimeException('No se pudo establecer conexión con la base de datos.');
        }

        self::$instance = $pdo;
        return self::$instance;
    }

    public static function driver(): string
    {
        return self::driverFromPdo(self::connection());
    }

    private static function driverFromPdo(PDO $pdo): string
    {
        $name = (string)$pdo->getAttribute(PDO::ATTR_DRIVER_NAME);
        return match ($name) {
            'pgsql' => 'pgsql',
            'sqlite' => 'sqlite',
            default => 'mysql',
        };
    }
}
`,
    },
    {
      path: 'src/Security/Auth.php',
      language: 'php',
      description: 'Autenticación segura con Argon2id/Bcrypt, sesiones HttpOnly, regeneración de ID y tokens CSRF.',
      content: `<?php
declare(strict_types=1);

namespace BaseCore\\Security;

use BaseCore\\Config\\Database;
use PDO;

final class Auth
{
    public static function startSession(): void
    {
        if (session_status() === PHP_SESSION_ACTIVE) {
            return;
        }

        $isHttps = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off');

        session_set_cookie_params([
            'lifetime' => (int)(getenv('SESSION_LIFETIME') ?: 3600),
            'path'     => '/',
            'domain'   => '',
            'secure'   => $isHttps,
            'httponly' => true,
            'samesite' => 'Lax',
        ]);

        session_name('basecore_sid');
        session_start();
    }

    public static function hashPassword(string $plainPassword): string
    {
        $algo = defined('PASSWORD_ARGON2ID') ? PASSWORD_ARGON2ID : PASSWORD_BCRYPT;
        return password_hash($plainPassword, $algo);
    }

    public static function verifyPassword(string $plainPassword, string $hash): bool
    {
        return password_verify($plainPassword, $hash);
    }

    public static function loginUser(array $user): void
    {
        self::startSession();
        session_regenerate_id(true);
        $_SESSION['user_id'] = (int)$user['id'];
        $_SESSION['csrf_token'] = bin2hex(random_bytes(32));
    }

    public static function logout(): void
    {
        self::startSession();
        $_SESSION = [];
        if (ini_get('session.use_cookies')) {
            $params = session_get_cookie_params();
            setcookie(
                session_name(),
                '',
                time() - 42000,
                $params['path'],
                $params['domain'],
                (bool)$params['secure'],
                (bool)$params['httponly']
            );
        }
        session_destroy();
    }

    public static function currentUser(): ?array
    {
        self::startSession();
        $userId = $_SESSION['user_id'] ?? null;
        if (!$userId) {
            return null;
        }

        $pdo = Database::connection();
        $stmt = $pdo->prepare(
            'SELECT u.id, u.full_name, u.username, u.email, u.status, u.role_id, r.name AS role_name, r.slug AS role_slug
             FROM users u
             INNER JOIN roles r ON r.id = u.role_id
             WHERE u.id = :id LIMIT 1'
        );
        $stmt->execute([':id' => (int)$userId]);
        $user = $stmt->fetch();

        if (!$user || $user['status'] !== 'active') {
            self::logout();
            return null;
        }

        $permStmt = $pdo->prepare(
            'SELECT p.code
             FROM permissions p
             INNER JOIN role_permissions rp ON rp.permission_id = p.id
             WHERE rp.role_id = :role_id'
        );
        $permStmt->execute([':role_id' => (int)$user['role_id']]);
        $user['permissions'] = $permStmt->fetchAll(PDO::FETCH_COLUMN);

        return $user;
    }

    public static function csrfToken(): string
    {
        self::startSession();
        if (empty($_SESSION['csrf_token'])) {
            $_SESSION['csrf_token'] = bin2hex(random_bytes(32));
        }
        return (string)$_SESSION['csrf_token'];
    }

    public static function verifyCsrf(?string $token): bool
    {
        self::startSession();
        $sessionToken = $_SESSION['csrf_token'] ?? '';
        return is_string($token) && $sessionToken !== '' && hash_equals($sessionToken, $token);
    }
}
`,
    },
    {
      path: 'src/Security/PermissionMiddleware.php',
      language: 'php',
      description: 'Guardia RBAC para validar sesión activa, CSRF en mutaciones y permisos granulares.',
      content: `<?php
declare(strict_types=1);

namespace BaseCore\\Security;

final class PermissionMiddleware
{
    public static function requireAuth(): array
    {
        $user = Auth::currentUser();
        if ($user === null) {
            self::deny(401, 'Sesión no iniciada o expirada.');
        }
        return $user;
    }

    public static function requirePermission(string $permissionCode): array
    {
        $user = self::requireAuth();
        if (!in_array($permissionCode, $user['permissions'] ?? [], true)) {
            self::deny(403, 'Permiso insuficiente para realizar esta acción: ' . $permissionCode);
        }
        return $user;
    }

    public static function requireCsrfOnMutation(): void
    {
        $method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
        if (in_array($method, ['POST', 'PUT', 'PATCH', 'DELETE'], true)) {
            $headerToken = $_SERVER['HTTP_X_CSRF_TOKEN'] ?? ($_POST['_csrf'] ?? null);
            if (!Auth::verifyCsrf(is_string($headerToken) ? $headerToken : null)) {
                self::deny(419, 'Token CSRF inválido o expirado.');
            }
        }
    }

    private static function deny(int $status, string $message): never
    {
        http_response_code($status);
        header('Content-Type: application/json; charset=utf-8');
        echo json_encode(['error' => $message], JSON_UNESCAPED_UNICODE);
        exit;
    }
}
`,
    },
    {
      path: 'src/Controllers/AuthController.php',
      language: 'php',
      description: 'Controlador de inicio de sesión, registro validado de nuevos usuarios y configuración inicial.',
      content: `<?php
declare(strict_types=1);

namespace BaseCore\\Controllers;

use BaseCore\\Config\\Database;
use BaseCore\\Security\\Auth;
use PDO;

final class AuthController
{
    public function bootstrapAdmin(array $input): array
    {
        $pdo = Database::connection();
        $count = (int)$pdo->query('SELECT COUNT(*) FROM users')->fetchColumn();
        if ($count > 0) {
            http_response_code(409);
            return ['error' => 'El sistema ya cuenta con un administrador inicializado.'];
        }

        $fullName = trim((string)($input['full_name'] ?? ''));
        $email = strtolower(trim((string)($input['email'] ?? '')));
        $password = (string)($input['password'] ?? '');

        if (mb_strlen($fullName) < 2 || !filter_var($email, FILTER_VALIDATE_EMAIL) || strlen($password) < 8) {
            http_response_code(422);
            return ['error' => 'Nombre, correo válido y contraseña de al menos 8 caracteres son obligatorios.'];
        }

        $roleId = (int)$pdo->query("SELECT id FROM roles WHERE slug = 'administrador' LIMIT 1")->fetchColumn();
        $stmt = $pdo->prepare(
            'INSERT INTO users (full_name, email, password_hash, role_id, status) VALUES (:name, :email, :hash, :role_id, :status)'
        );
        $stmt->execute([
            ':name'    => $fullName,
            ':email'   => $email,
            ':hash'    => Auth::hashPassword($password),
            ':role_id' => $roleId,
            ':status'  => 'active',
        ]);

        $userId = (int)$pdo->lastInsertId();
        Auth::loginUser(['id' => $userId]);

        return ['ok' => true, 'user' => Auth::currentUser(), 'csrf_token' => Auth::csrfToken()];
    }

    public function register(array $input): array
    {
        $fullName = trim((string)($input['full_name'] ?? ''));
        $email = strtolower(trim((string)($input['email'] ?? '')));
        $password = (string)($input['password'] ?? '');

        if (mb_strlen($fullName) < 2 || !filter_var($email, FILTER_VALIDATE_EMAIL)) {
            http_response_code(422);
            return ['error' => 'Proporciona un nombre y un correo electrónico válido.'];
        }
        if (strlen($password) < 8 || !preg_match('/[A-Za-z]/', $password) || !preg_match('/\\d/', $password)) {
            http_response_code(422);
            return ['error' => 'La contraseña debe tener al menos 8 caracteres, incluyendo letras y números.'];
        }

        $pdo = Database::connection();
        $exists = $pdo->prepare('SELECT id FROM users WHERE email = :email LIMIT 1');
        $exists->execute([':email' => $email]);
        if ($exists->fetch()) {
            http_response_code(409);
            return ['error' => 'Ya existe una cuenta registrada con ese correo electrónico.'];
        }

        $defaultRoleId = (int)$pdo->query("SELECT id FROM roles WHERE slug = 'visor' LIMIT 1")->fetchColumn();
        $mode = getenv('REGISTRATION_MODE') ?: 'open';
        $status = $mode === 'approval' ? 'pending' : 'active';

        $stmt = $pdo->prepare(
            'INSERT INTO users (full_name, email, password_hash, role_id, status) VALUES (:name, :email, :hash, :role_id, :status)'
        );
        $stmt->execute([
            ':name'    => $fullName,
            ':email'   => $email,
            ':hash'    => Auth::hashPassword($password),
            ':role_id' => $defaultRoleId,
            ':status'  => $status,
        ]);

        if ($status === 'pending') {
            return ['pending_approval' => true, 'message' => 'Cuenta creada. Un administrador debe aprobar tu acceso.'];
        }

        $userId = (int)$pdo->lastInsertId();
        Auth::loginUser(['id' => $userId]);

        return ['ok' => true, 'user' => Auth::currentUser(), 'csrf_token' => Auth::csrfToken()];
    }

    public function createUserByAdmin(array $input): array
    {
        $actor = \\BaseCore\\Security\\PermissionMiddleware::requirePermission('users.create');
        $isAdmin = ($actor['role_slug'] ?? '') === 'administrador';

        $fullName = trim((string)($input['full_name'] ?? ''));
        $email = strtolower(trim((string)($input['email'] ?? '')));
        $username = strtolower(trim((string)($input['username'] ?? '')));
        $withoutEmail = !empty($input['without_email']) || $email === '';
        $password = (string)($input['password'] ?? '');
        $roleId = (int)($input['role_id'] ?? 0);

        if ($withoutEmail && !$isAdmin) {
            http_response_code(403);
            return ['error' => 'Solo el administrador puede crear usuarios sin correo electrónico.'];
        }
        if (mb_strlen($fullName) < 2 || strlen($password) < 8) {
            http_response_code(422);
            return ['error' => 'Nombre y contraseña válida son obligatorios.'];
        }
        if (!$withoutEmail && !filter_var($email, FILTER_VALIDATE_EMAIL)) {
            http_response_code(422);
            return ['error' => 'Correo electrónico inválido.'];
        }

        $pdo = Database::connection();
        $emailValue = $withoutEmail ? null : $email;
        $usernameValue = $username !== '' ? $username : ($emailValue === null ? 'usr_' . bin2hex(random_bytes(4)) : null);

        $stmt = $pdo->prepare(
            'INSERT INTO users (full_name, username, email, password_hash, role_id, status) VALUES (:name, :username, :email, :hash, :role_id, :status)'
        );
        $stmt->execute([
            ':name'     => $fullName,
            ':username' => $usernameValue,
            ':email'    => $emailValue,
            ':hash'     => Auth::hashPassword($password),
            ':role_id'  => $roleId,
            ':status'   => 'active',
        ]);

        return ['ok' => true, 'id' => (int)$pdo->lastInsertId(), 'username' => $usernameValue];
    }

    public function login(array $input): array
    {
        $identifier = strtolower(trim((string)($input['identifier'] ?? $input['email'] ?? '')));
        $password = (string)($input['password'] ?? '');

        $pdo = Database::connection();
        $stmt = $pdo->prepare(
            'SELECT id, password_hash, status FROM users WHERE email = :id OR username = :id LIMIT 1'
        );
        $stmt->execute([':id' => $identifier]);
        $user = $stmt->fetch(PDO::FETCH_ASSOC);

        if (!$user || !Auth::verifyPassword($password, $user['password_hash'])) {
            http_response_code(401);
            return ['error' => 'Credenciales incorrectas.'];
        }

        if ($user['status'] !== 'active') {
            http_response_code(403);
            return ['error' => 'La cuenta no está activa actualmente (estado: ' . $user['status'] . ').'];
        }

        $pdo->prepare('UPDATE users SET last_login_at = CURRENT_TIMESTAMP WHERE id = :id')
            ->execute([':id' => (int)$user['id']]);

        Auth::loginUser($user);
        return ['ok' => true, 'user' => Auth::currentUser(), 'csrf_token' => Auth::csrfToken()];
    }
}
`,
    },
    {
      path: 'src/Controllers/RoleController.php',
      language: 'php',
      description: 'Administración de roles y actualización atómica de la matriz de permisos.',
      content: `<?php
declare(strict_types=1);

namespace BaseCore\\Controllers;

use BaseCore\\Config\\Database;
use BaseCore\\Security\\PermissionMiddleware;
use PDO;

final class RoleController
{
    public function index(): array
    {
        PermissionMiddleware::requirePermission('roles.manage');
        $pdo = Database::connection();

        $roles = $pdo->query('SELECT id, name, slug, description, is_system FROM roles ORDER BY id ASC')->fetchAll();
        $permissions = $pdo->query('SELECT id, code, name, category, description FROM permissions ORDER BY id ASC')->fetchAll();
        $mappings = $pdo->query('SELECT role_id, permission_id FROM role_permissions')->fetchAll();

        return [
            'roles'       => $roles,
            'permissions' => $permissions,
            'mappings'    => $mappings,
        ];
    }

    public function updatePermissions(int $roleId, array $permissionIds): array
    {
        PermissionMiddleware::requirePermission('roles.manage');
        $pdo = Database::connection();

        $pdo->beginTransaction();
        try {
            $pdo->prepare('DELETE FROM role_permissions WHERE role_id = :role_id')
                ->execute([':role_id' => $roleId]);

            $insert = $pdo->prepare('INSERT INTO role_permissions (role_id, permission_id) VALUES (:role_id, :perm_id)');
            foreach ($permissionIds as $permId) {
                $insert->execute([
                    ':role_id' => $roleId,
                    ':perm_id' => (int)$permId,
                ]);
            }
            $pdo->commit();
        } catch (\\Throwable $e) {
            $pdo->rollBack();
            throw $e;
        }

        return ['ok' => true];
    }
}
`,
    },
    {
      path: 'src/Controllers/DatabaseController.php',
      language: 'php',
      description: 'Explorador seguro multi-motor (MySQL, PostgreSQL y SQLite) con validación estricta de identificadores.',
      content: `<?php
declare(strict_types=1);

namespace BaseCore\\Controllers;

use BaseCore\\Config\\Database;
use BaseCore\\Security\\PermissionMiddleware;
use PDO;

final class DatabaseController
{
    private const BLOCKED_TABLES = ['users', 'roles', 'permissions', 'role_permissions', 'audit_logs'];

    public function listTables(): array
    {
        PermissionMiddleware::requirePermission('db.read');
        $pdo = Database::connection();
        $driver = Database::driver();

        $names = match ($driver) {
            'sqlite' => $pdo->query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name ASC")->fetchAll(PDO::FETCH_COLUMN),
            'pgsql'  => $pdo->query("SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename ASC")->fetchAll(PDO::FETCH_COLUMN),
            default  => $pdo->query('SHOW TABLES')->fetchAll(PDO::FETCH_COLUMN),
        };

        $filtered = array_values(array_filter(
            $names,
            static fn(string $name): bool => !in_array(strtolower($name), self::BLOCKED_TABLES, true)
        ));

        return ['driver' => $driver, 'tables' => $filtered];
    }

    public function listRows(string $table, int $limit = 50): array
    {
        PermissionMiddleware::requirePermission('db.read');
        $safeTable = $this->resolveSafeTable($table);
        $pdo = Database::connection();

        $stmt = $pdo->prepare("SELECT * FROM {$safeTable} ORDER BY id DESC LIMIT :limit");
        $stmt->bindValue(':limit', max(1, min($limit, 200)), PDO::PARAM_INT);
        $stmt->execute();

        return ['table' => $safeTable, 'rows' => $stmt->fetchAll()];
    }

    public function insertRow(string $table, array $payload): array
    {
        PermissionMiddleware::requirePermission('db.write');
        $safeTable = $this->resolveSafeTable($table);
        $pdo = Database::connection();

        $columns = array_keys($payload);
        $validColumns = array_filter($columns, static fn(string $c): bool => (bool)preg_match('/^[a-zA-Z_][a-zA-Z0-9_]*$/', $c));
        if (empty($validColumns)) {
            http_response_code(422);
            return ['error' => 'No se proporcionaron columnas válidas.'];
        }

        $colsSql = implode(', ', $validColumns);
        $placeholders = implode(', ', array_map(static fn(string $c): string => ':' . $c, $validColumns));
        $stmt = $pdo->prepare("INSERT INTO {$safeTable} ({$colsSql}) VALUES ({$placeholders})");

        foreach ($validColumns as $col) {
            $stmt->bindValue(':' . $col, $payload[$col]);
        }
        $stmt->execute();

        return ['ok' => true, 'id' => (int)$pdo->lastInsertId()];
    }

    public function createTable(string $table, array $columns): array
    {
        PermissionMiddleware::requirePermission('db.schema');
        $safeTable = $this->resolveSafeTable($table);
        $pdo = Database::connection();
        $driver = Database::driver();
        $typeMap = $this->typeMapForDriver($driver);

        $pkDef = match ($driver) {
            'sqlite' => 'id INTEGER PRIMARY KEY AUTOINCREMENT',
            'pgsql'  => 'id SERIAL PRIMARY KEY',
            default  => 'id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY',
        };

        $defs = [$pkDef];
        foreach ($columns as $col) {
            $name = (string)($col['name'] ?? '');
            $type = strtoupper((string)($col['type'] ?? 'TEXT'));
            if (!preg_match('/^[a-zA-Z_][a-zA-Z0-9_]*$/', $name) || !isset($typeMap[$type])) {
                http_response_code(422);
                return ['error' => 'Columna o tipo inválido: ' . $name];
            }
            $nullable = !empty($col['required']) ? 'NOT NULL' : 'NULL';
            $defs[] = "{$name} {$typeMap[$type]} {$nullable}";
        }

        $sql = sprintf('CREATE TABLE %s (%s)', $safeTable, implode(', ', $defs));
        $pdo->exec($sql);

        return ['ok' => true, 'table' => $safeTable, 'driver' => $driver];
    }

    public function updateTable(string $table, string $newName, array $columns): array
    {
        PermissionMiddleware::requirePermission('db.schema');
        $safeTable = $this->resolveSafeTable($table);
        $safeNewName = $this->resolveSafeTable($newName ?: $table);
        $pdo = Database::connection();
        $driver = Database::driver();
        $typeMap = $this->typeMapForDriver($driver);

        $pdo->beginTransaction();
        try {
            if ($safeNewName !== $safeTable) {
                if ($driver === 'mysql') {
                    $pdo->exec("RENAME TABLE {$safeTable} TO {$safeNewName}");
                } else {
                    $pdo->exec("ALTER TABLE {$safeTable} RENAME TO {$safeNewName}");
                }
                $safeTable = $safeNewName;
            }

            foreach ($columns as $col) {
                $name = (string)($col['name'] ?? '');
                $orig = isset($col['originalName']) ? (string)$col['originalName'] : null;
                $type = strtoupper((string)($col['type'] ?? 'TEXT'));
                if (!preg_match('/^[a-zA-Z_][a-zA-Z0-9_]*$/', $name) || !isset($typeMap[$type])) {
                    throw new \\InvalidArgumentException('Columna o tipo inválido: ' . $name);
                }
                $required = !empty($col['required']);
                $nullable = $required ? 'NOT NULL' : 'NULL';

                if ($orig && preg_match('/^[a-zA-Z_][a-zA-Z0-9_]*$/', $orig)) {
                    if ($driver === 'mysql') {
                        $pdo->exec("ALTER TABLE {$safeTable} CHANGE COLUMN {$orig} {$name} {$typeMap[$type]} {$nullable}");
                    } elseif ($driver === 'pgsql') {
                        if ($orig !== $name) {
                            $pdo->exec("ALTER TABLE {$safeTable} RENAME COLUMN {$orig} TO {$name}");
                        }
                        $pdo->exec("ALTER TABLE {$safeTable} ALTER COLUMN {$name} TYPE {$typeMap[$type]}");
                        $pdo->exec(sprintf('ALTER TABLE %s ALTER COLUMN %s %s NOT NULL', $safeTable, $name, $required ? 'SET' : 'DROP'));
                    } else {
                        if ($orig !== $name) {
                            $pdo->exec("ALTER TABLE {$safeTable} RENAME COLUMN {$orig} TO {$name}");
                        }
                    }
                } else {
                    $pdo->exec("ALTER TABLE {$safeTable} ADD COLUMN {$name} {$typeMap[$type]} {$nullable}");
                }
            }
            $pdo->commit();
        } catch (\\Throwable $e) {
            if ($pdo->inTransaction()) {
                $pdo->rollBack();
            }
            throw $e;
        }

        return ['ok' => true, 'tableName' => $safeTable, 'driver' => $driver];
    }

    public function dropTable(string $table): array
    {
        PermissionMiddleware::requirePermission('db.schema');
        $safeTable = $this->resolveSafeTable($table);
        Database::connection()->exec("DROP TABLE {$safeTable}");
        return ['ok' => true];
    }

    private function typeMapForDriver(string $driver): array
    {
        return match ($driver) {
            'pgsql' => [
                'TEXT'     => 'VARCHAR(255)',
                'INTEGER'  => 'INTEGER',
                'REAL'     => 'DOUBLE PRECISION',
                'BOOLEAN'  => 'BOOLEAN',
                'DATETIME' => 'TIMESTAMPTZ',
            ],
            'sqlite' => [
                'TEXT'     => 'TEXT',
                'INTEGER'  => 'INTEGER',
                'REAL'     => 'REAL',
                'BOOLEAN'  => 'INTEGER',
                'DATETIME' => 'TEXT',
            ],
            default => [
                'TEXT'     => 'VARCHAR(255)',
                'INTEGER'  => 'INT',
                'REAL'     => 'DOUBLE',
                'BOOLEAN'  => 'TINYINT(1)',
                'DATETIME' => 'DATETIME',
            ],
        };
    }

    private function resolveSafeTable(string $table): string
    {
        if (!preg_match('/^[a-zA-Z_][a-zA-Z0-9_]*$/', $table) || in_array(strtolower($table), self::BLOCKED_TABLES, true)) {
            http_response_code(400);
            throw new \\InvalidArgumentException('Tabla no permitida o inválida.');
        }
        return $table;
    }
}
`,
    },
    {
      path: 'public/index.php',
      language: 'php',
      description: 'Controlador frontal PHP con enrutamiento REST, cabeceras de seguridad y CSRF.',
      content: `<?php
declare(strict_types=1);

require_once __DIR__ . '/../vendor/autoload.php';

use BaseCore\\Controllers\\AuthController;
use BaseCore\\Controllers\\DatabaseController;
use BaseCore\\Controllers\\RoleController;
use BaseCore\\Security\\Auth;
use BaseCore\\Security\\PermissionMiddleware;

header('X-Content-Type-Options: nosniff');
header('Referrer-Policy: strict-origin-when-cross-origin');
header('Content-Type: application/json; charset=utf-8');

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
$path = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?: '/';
$body = json_decode((string)file_get_contents('php://input'), true) ?: [];

try {
    if ($path === '/api/auth/login' && $method === 'POST') {
        echo json_encode((new AuthController())->login($body), JSON_UNESCAPED_UNICODE);
        exit;
    }

    if ($path === '/api/auth/register' && $method === 'POST') {
        echo json_encode((new AuthController())->register($body), JSON_UNESCAPED_UNICODE);
        exit;
    }

    if ($path === '/api/auth/bootstrap' && $method === 'POST') {
        echo json_encode((new AuthController())->bootstrapAdmin($body), JSON_UNESCAPED_UNICODE);
        exit;
    }

    if ($path === '/api/auth/me' && $method === 'GET') {
        echo json_encode(['user' => Auth::currentUser(), 'csrf_token' => Auth::csrfToken()], JSON_UNESCAPED_UNICODE);
        exit;
    }

    PermissionMiddleware::requireCsrfOnMutation();

    if ($path === '/api/roles' && $method === 'GET') {
        echo json_encode((new RoleController())->index(), JSON_UNESCAPED_UNICODE);
        exit;
    }

    if ($path === '/api/db/tables' && $method === 'GET') {
        echo json_encode((new DatabaseController())->listTables(), JSON_UNESCAPED_UNICODE);
        exit;
    }

    if ($path === '/api/db/tables' && $method === 'POST') {
        $db = new DatabaseController();
        echo json_encode(
            $db->createTable((string)($body['tableName'] ?? ''), (array)($body['columns'] ?? [])),
            JSON_UNESCAPED_UNICODE
        );
        exit;
    }

    if (preg_match('#^/api/db/tables/([a-zA-Z0-9_]+)$#', $path, $m)) {
        $db = new DatabaseController();
        if ($method === 'GET') {
            echo json_encode($db->listRows($m[1]), JSON_UNESCAPED_UNICODE);
            exit;
        }
        if ($method === 'POST') {
            echo json_encode($db->insertRow($m[1], $body), JSON_UNESCAPED_UNICODE);
            exit;
        }
        if ($method === 'PUT') {
            echo json_encode(
                $db->updateTable($m[1], (string)($body['newTableName'] ?? $m[1]), (array)($body['columns'] ?? [])),
                JSON_UNESCAPED_UNICODE
            );
            exit;
        }
        if ($method === 'DELETE') {
            echo json_encode($db->dropTable($m[1]), JSON_UNESCAPED_UNICODE);
            exit;
        }
    }

    http_response_code(404);
    echo json_encode(['error' => 'Ruta no encontrada.'], JSON_UNESCAPED_UNICODE);
} catch (\\Throwable $e) {
    http_response_code(500);
    echo json_encode(['error' => 'Error interno del servidor.'], JSON_UNESCAPED_UNICODE);
}
`,
    },
    {
      path: 'public/.htaccess',
      language: 'env',
      description: 'Configuración Apache (mod_rewrite, cabecera Authorization Bearer y protección de archivos).',
      content: `<IfModule mod_rewrite.c>
    RewriteEngine On

    # Conservar cabecera Authorization para tokens Bearer en Apache
    RewriteCond %{HTTP:Authorization} .
    RewriteRule .* - [E=HTTP_AUTHORIZATION:%{HTTP:Authorization}]

    # Redirigir rutas API hacia el controlador frontal public/index.php
    RewriteCond %{REQUEST_FILENAME} !-f
    RewriteCond %{REQUEST_FILENAME} !-d
    RewriteRule ^ index.php [QSA,L]
</IfModule>

<IfModule mod_headers.c>
    Header always set X-Content-Type-Options "nosniff"
    Header always set X-Frame-Options "SAMEORIGIN"
    Header always set Referrer-Policy "strict-origin-when-cross-origin"
</IfModule>

Options -Indexes
`,
    },
    {
      path: 'apache/httpd-vhosts.conf',
      language: 'env',
      description: 'Plantilla VirtualHost de Apache para XAMPP (Windows) o Apache2 (Linux/macOS).',
      content: `# VirtualHost Apache para BaseCore PHP (XAMPP / Apache 2.4)
<VirtualHost *:80>
    ServerName basecore.local
    DocumentRoot "C:/xampp/htdocs/basecore/public"

    <Directory "C:/xampp/htdocs/basecore/public">
        AllowOverride All
        Require all granted
    </Directory>

    # Proxy opcional si prefieres enrutar /api hacia el servicio Node/BaseCore:
    # ProxyPreserveHost On
    # ProxyPass "/api" "http://127.0.0.1:3000/api"
    # ProxyPassReverse "/api" "http://127.0.0.1:3000/api"

    ErrorLog "logs/basecore-error.log"
    CustomLog "logs/basecore-access.log" common
</VirtualHost>
`,
    },
    {
      path: 'Dockerfile',
      language: 'docker',
      description: 'Imagen PHP 8.3 multiplataforma (amd64/arm64) con extensiones PDO MySQL, PostgreSQL y SQLite.',
      content: `FROM php:8.3-cli-alpine

RUN apk add --no-cache libpq-dev sqlite-dev \\
    && docker-php-ext-install pdo pdo_mysql pdo_pgsql pdo_sqlite

COPY --from=composer:2 /usr/bin/composer /usr/bin/composer

WORKDIR /app
COPY . /app

RUN composer dump-autoload --optimize --no-dev

EXPOSE 8000

CMD ["php", "-S", "0.0.0.0:8000", "-t", "public"]
`,
    },
    {
      path: 'docker-compose.yml',
      language: 'yaml',
      description: 'Orquestación multiplataforma lista para Windows, macOS (Intel/Apple Silicon) y Linux.',
      content: `services:
  app:
    build: .
    ports:
      - "8000:8000"
    environment:
      APP_ENV: production
      DB_DRIVER: ${driver}
      DB_DSN: "${
        driver === 'mysql'
          ? 'mysql:host=db;port=3306;dbname=basecore_db;charset=utf8mb4'
          : driver === 'pgsql'
            ? 'pgsql:host=db;port=5432;dbname=basecore_db'
            : 'sqlite:database/basecore.sqlite'
      }"
      DB_USER: ${driver === 'sqlite' ? '' : 'basecore'}
      DB_PASS: ${driver === 'sqlite' ? '' : 'change_me_securely'}
      SESSION_LIFETIME: 3600
      REGISTRATION_MODE: open
${
  driver === 'sqlite'
    ? `    volumes:
      - basecore_sqlite:/app/database

volumes:
  basecore_sqlite:`
    : driver === 'pgsql'
      ? `    depends_on:
      - db

  db:
    image: postgres:16-alpine
    environment:
      POSTGRES_DB: basecore_db
      POSTGRES_USER: basecore
      POSTGRES_PASSWORD: change_me_securely
    volumes:
      - ./database/schema.sql:/docker-entrypoint-initdb.d/01-schema.sql:ro
      - pg_data:/var/lib/postgresql/data

volumes:
  pg_data:`
      : `    depends_on:
      - db

  db:
    image: mysql:8.0
    environment:
      MYSQL_DATABASE: basecore_db
      MYSQL_USER: basecore
      MYSQL_PASSWORD: change_me_securely
      MYSQL_ROOT_PASSWORD: root_change_me
    volumes:
      - ./database/schema.sql:/docker-entrypoint-initdb.d/01-schema.sql:ro
      - mysql_data:/var/lib/mysql

volumes:
  mysql_data:`
}
`,
    },
    {
      path: 'README.md',
      language: 'markdown',
      description: 'Guía multiplataforma (Windows, macOS, Linux y Docker) para ejecutar y desplegar BaseCore PHP.',
      content: `# BaseCore PHP — Proyecto Multiplataforma (${driver.toUpperCase()})

Proyecto PHP 8.2+ orientado a objetos con arquitectura PSR-4, conexión PDO multi-motor (MySQL, PostgreSQL y SQLite), autenticación segura y control de acceso basado en roles (RBAC).

## Requisitos
- **Opción A (Docker — recomendada para Windows, macOS Apple Silicon/Intel y Linux)**: Docker Desktop o Docker Engine + Compose.
- **Opción B (Instalación nativa)**: PHP 8.2+ (\`ext-pdo\`, \`ext-json\`) y Composer.
- Base de datos objetivo: ${driver === 'mysql' ? 'MySQL 8.0+ / MariaDB 10.6+' : driver === 'pgsql' ? 'PostgreSQL 15+' : 'SQLite 3'}

## Arranque con Docker (cualquier sistema operativo)

\`\`\`bash
docker compose up -d --build
\`\`\`

La API quedará disponible en \`http://localhost:8000\`.

## Instalación nativa por sistema operativo

### Linux y macOS
1. Copia \`.env.example\` a \`.env\`:
   \`\`\`bash
   cp .env.example .env
   \`\`\`
2. Importa \`database/schema.sql\` en tu motor ${driver.toUpperCase()} y ejecuta:
   \`\`\`bash
   composer dump-autoload
   composer serve
   \`\`\`

### Windows (PowerShell)
1. Copia \`.env.example\` a \`.env\`:
   \`\`\`powershell
   Copy-Item .env.example .env
   \`\`\`
2. Ajusta \`DB_DSN\`, \`DB_USER\` y \`DB_PASS\` en \`.env\` (para SQLite funciona con rutas relativas usando \`DIRECTORY_SEPARATOR\`).
3. Ejecuta:
   \`\`\`powershell
   composer dump-autoload
   php -S 127.0.0.1:8000 -t public
   \`\`\`

## Inicialización de administrador
Realiza una petición \`POST /api/auth/bootstrap\` con \`full_name\`, \`email\` y \`password\` (mínimo 8 caracteres) para crear el primer Administrador.

## Medidas de seguridad incluidas
- Contraseñas cifradas con \`PASSWORD_ARGON2ID\` (respaldo \`PASSWORD_BCRYPT\`).
- Cookies de sesión con \`HttpOnly\`, \`SameSite=Lax\` y regeneración de identificador tras el login.
- Protección CSRF mediante \`hash_equals()\` en todas las rutas de escritura.
- Sentencias SQL parametrizadas vía PDO (\`ATTR_EMULATE_PREPARES => false\`) y validación estricta de identificadores en MySQL, PostgreSQL y SQLite.
`,
    },
  ];
}
