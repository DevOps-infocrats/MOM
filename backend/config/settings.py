from pathlib import Path

import environ
from corsheaders.defaults import default_headers

BASE_DIR = Path(__file__).resolve().parent.parent
ROOT_DIR = BASE_DIR.parent
env = environ.Env(DEBUG=(bool, False))
env_file = ROOT_DIR / ".env"
if env_file.exists():
    env.read_env(env_file)

SECRET_KEY = env("SECRET_KEY", default="local-only-insecure-key-change-before-deploy")
DEBUG = env.bool("DEBUG", default=False)
ENABLE_DEVELOPER_WORKSPACE_ROLE = env.bool("ENABLE_DEVELOPER_WORKSPACE_ROLE", default=False)
PLANNER_ENABLED = env.bool("PLANNER_ENABLED", default=True)
PROJECT_PLANNING_ENABLED = env.bool("PROJECT_PLANNING_ENABLED", default=True)
ALLOWED_HOSTS = env.list("ALLOWED_HOSTS", default=["localhost", "127.0.0.1"])
FRONTEND_URL = env("FRONTEND_URL", default="http://localhost:5173").rstrip("/")
ALLOW_LOCAL_INVITATION_EMAIL = env.bool("ALLOW_LOCAL_INVITATION_EMAIL", default=False)
MICROSOFT_TENANT_ID = env("MICROSOFT_TENANT_ID", default="organizations")
MICROSOFT_CLIENT_ID = env("MICROSOFT_CLIENT_ID", default="")
MICROSOFT_CLIENT_SECRET = env("MICROSOFT_CLIENT_SECRET", default="")
MICROSOFT_REDIRECT_URI = env("MICROSOFT_REDIRECT_URI", default="http://127.0.0.1:8000/api/v1/home/teams/callback/")
MICROSOFT_TOKEN_ENCRYPTION_KEY = env("MICROSOFT_TOKEN_ENCRYPTION_KEY", default="")
CONNECTOR_TOKEN_ENCRYPTION_KEY = env("CONNECTOR_TOKEN_ENCRYPTION_KEY", default="") or MICROSOFT_TOKEN_ENCRYPTION_KEY
CONNECTOR_TOKEN_ENCRYPTION_KEYS = env("CONNECTOR_TOKEN_ENCRYPTION_KEYS", default="")
ZOOM_CLIENT_ID = env("ZOOM_CLIENT_ID", default="")
ZOOM_CLIENT_SECRET = env("ZOOM_CLIENT_SECRET", default="")
ZOOM_REDIRECT_URI = env("ZOOM_REDIRECT_URI", default="http://127.0.0.1:8000/api/v1/home/zoom/callback/")
GOOGLE_CLIENT_ID = env("GOOGLE_CLIENT_ID", default="")
GOOGLE_CLIENT_SECRET = env("GOOGLE_CLIENT_SECRET", default="")
GOOGLE_REDIRECT_URI = env("GOOGLE_REDIRECT_URI", default="http://localhost:8000/api/v1/home/google/callback/")
SEED_ADMIN_EMAIL = env("SEED_ADMIN_EMAIL", default="admin@local.test")
SEED_ADMIN_PASSWORD = env("SEED_ADMIN_PASSWORD", default="")

INSTALLED_APPS = [
    "django.contrib.admin",
    "django.contrib.auth",
    "django.contrib.contenttypes",
    "django.contrib.sessions",
    "django.contrib.messages",
    "daphne",
    "django.contrib.staticfiles",
    "corsheaders",
    "rest_framework",
    "rest_framework_simplejwt.token_blacklist",
    "channels",
    "apps.authentication.apps.AuthenticationConfig",
    "apps.workspaces.apps.WorkspacesConfig",
    "apps.planner.apps.PlannerConfig",
    "apps.project_planning.apps.ProjectPlanningConfig",
    "apps.hierarchy.apps.HierarchyConfig",
    "apps.home.apps.HomeConfig",
    "apps.task_push",
    "apps.portal_settings.apps.PortalSettingsConfig",
    "apps.chat.apps.ChatConfig",
]

MIDDLEWARE = [
    "django.middleware.security.SecurityMiddleware",
    "corsheaders.middleware.CorsMiddleware",
    "django.contrib.sessions.middleware.SessionMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
    "django.contrib.auth.middleware.AuthenticationMiddleware",
    "django.contrib.messages.middleware.MessageMiddleware",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
]

ROOT_URLCONF = "config.urls"
TEMPLATES = [
    {
        "BACKEND": "django.template.backends.django.DjangoTemplates",
        "DIRS": [],
        "APP_DIRS": True,
        "OPTIONS": {
            "context_processors": [
                "django.template.context_processors.request",
                "django.contrib.auth.context_processors.auth",
                "django.contrib.messages.context_processors.messages",
            ],
        },
    },
]
WSGI_APPLICATION = "config.wsgi.application"
ASGI_APPLICATION = "config.asgi.application"
REDIS_URL = env("REDIS_URL", default="")
if REDIS_URL:
    CHANNEL_LAYERS = {"default": {"BACKEND": "channels_redis.core.RedisChannelLayer", "CONFIG": {"hosts": [REDIS_URL]}}}
else:
    # Local single-process chat works without Redis. Production should set REDIS_URL.
    CHANNEL_LAYERS = {"default": {"BACKEND": "channels.layers.InMemoryChannelLayer"}}

DATABASES = {
    "default": {
        "ENGINE": "django.db.backends.postgresql",
        "NAME": env("DB_NAME", default="portal_db"),
        "USER": env("DB_USER", default="postgres"),
        "PASSWORD": env("DB_PASSWORD", default=""),
        "HOST": env("DB_HOST", default="127.0.0.1"),
        "PORT": env("DB_PORT", default="5432"),
        "CONN_MAX_AGE": 60,
        "OPTIONS": {"connect_timeout": 5},
    }
}

AUTH_USER_MODEL = "authentication.User"
AUTHENTICATION_BACKENDS = ["apps.authentication.backends.EmailBackend"]

AUTH_PASSWORD_VALIDATORS = [
    {"NAME": "django.contrib.auth.password_validation.UserAttributeSimilarityValidator"},
    {"NAME": "django.contrib.auth.password_validation.MinimumLengthValidator", "OPTIONS": {"min_length": 10}},
    {"NAME": "django.contrib.auth.password_validation.CommonPasswordValidator"},
    {"NAME": "django.contrib.auth.password_validation.NumericPasswordValidator"},
]

LANGUAGE_CODE = "en-us"
TIME_ZONE = "UTC"
USE_I18N = True
USE_TZ = True
STATIC_URL = "static/"
DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"
MEDIA_ROOT = env("MEDIA_ROOT", default=str(ROOT_DIR / "media"))
MEDIA_URL = "/media/"
CHAT_S3_BUCKET = env("CHAT_S3_BUCKET", default="")
STORAGES = {
    "default": {"BACKEND": "django.core.files.storage.FileSystemStorage", "OPTIONS": {"location": MEDIA_ROOT}},
    "staticfiles": {"BACKEND": "django.contrib.staticfiles.storage.StaticFilesStorage"},
}
if CHAT_S3_BUCKET:
    STORAGES["default"] = {
        "BACKEND": "storages.backends.s3.S3Storage",
        "OPTIONS": {
            "bucket_name": CHAT_S3_BUCKET,
            "region_name": env("CHAT_S3_REGION", default=""),
            "endpoint_url": env("CHAT_S3_ENDPOINT_URL", default="") or None,
            "default_acl": None,
            "querystring_auth": True,
            "file_overwrite": False,
        },
    }

CORS_ALLOWED_ORIGINS = env.list(
    "CORS_ALLOWED_ORIGINS", default=["http://localhost:5173", "http://127.0.0.1:5173"]
)
CORS_ALLOW_CREDENTIALS = True
CSRF_TRUSTED_ORIGINS = env.list("CSRF_TRUSTED_ORIGINS", default=CORS_ALLOWED_ORIGINS)
CORS_ALLOW_HEADERS = (*default_headers, "x-workspace-id", "x-api-key", "if-match", "idempotency-key")
CORS_EXPOSE_HEADERS = ["ETag", "Location", "Retry-After"]

REST_FRAMEWORK = {
    "DEFAULT_AUTHENTICATION_CLASSES": ["apps.workspaces.authentication.WorkspaceJWTAuthentication"],
    "DEFAULT_PERMISSION_CLASSES": ["rest_framework.permissions.IsAuthenticated"],
    "DEFAULT_THROTTLE_RATES": {
        "teams_agenda_import": "12/hour",
        "login": "10/minute",
        "register": "5/hour",
        "token_refresh": "60/minute",
        "password_reset": "5/hour",
        "password_reset_confirm": "10/hour",
        "oauth_connect": "10/minute",
        "oauth_callback": "20/minute",
    },
}

from datetime import timedelta

SIMPLE_JWT = {
    "ACCESS_TOKEN_LIFETIME": timedelta(minutes=15),
    "REFRESH_TOKEN_LIFETIME": timedelta(days=7),
    "ROTATE_REFRESH_TOKENS": True,
    "BLACKLIST_AFTER_ROTATION": True,
    "UPDATE_LAST_LOGIN": True,
    "AUTH_HEADER_TYPES": ("Bearer",),
}

PORTAL_EMAIL_FALLBACK_BACKEND = env(
    "EMAIL_BACKEND", default="django.core.mail.backends.console.EmailBackend"
)
EMAIL_BACKEND = "apps.portal_settings.email_backend.PortalManagedEmailBackend"
EMAIL_HOST = env("EMAIL_HOST", default="")
EMAIL_PORT = env.int("EMAIL_PORT", default=587)
EMAIL_HOST_USER = env("EMAIL_HOST_USER", default="")
EMAIL_HOST_PASSWORD = env("EMAIL_HOST_PASSWORD", default="")
EMAIL_USE_TLS = env.bool("EMAIL_USE_TLS", default=True)
EMAIL_USE_SSL = env.bool("EMAIL_USE_SSL", default=False)
EMAIL_TIMEOUT = env.int("EMAIL_TIMEOUT", default=15)
DEFAULT_FROM_EMAIL = env("DEFAULT_FROM_EMAIL", default="Workboard <no-reply@localhost>")
TASK_ASSIGNMENT_EMAIL_ENABLED = env.bool("TASK_ASSIGNMENT_EMAIL_ENABLED", default=True)
TASK_ASSIGNMENT_EMAIL_URL = env("TASK_ASSIGNMENT_EMAIL_URL", default=FRONTEND_URL)
PORTAL_SETTINGS_ENCRYPTION_KEYS = env("PORTAL_SETTINGS_ENCRYPTION_KEYS", default="")
SECURE_CONTENT_TYPE_NOSNIFF = True
X_FRAME_OPTIONS = "DENY"

# Separate OAuth applications keep email/calendar and GitHub permissions isolated.
GMAIL_CLIENT_ID = env("GMAIL_CLIENT_ID", default="")
GMAIL_CLIENT_SECRET = env("GMAIL_CLIENT_SECRET", default="")
GMAIL_REDIRECT_URI = env("GMAIL_REDIRECT_URI", default="http://localhost:8000/api/v1/home/gmail/callback/")
GITHUB_CLIENT_ID = env("GITHUB_CLIENT_ID", default="")
GITHUB_CLIENT_SECRET = env("GITHUB_CLIENT_SECRET", default="")
GITHUB_REDIRECT_URI = env("GITHUB_REDIRECT_URI", default="http://127.0.0.1:8000/api/v1/home/github/callback/")

FIGMA_CLIENT_ID = env("FIGMA_CLIENT_ID", default="")
FIGMA_CLIENT_SECRET = env("FIGMA_CLIENT_SECRET", default="")
FIGMA_REDIRECT_URI = env("FIGMA_REDIRECT_URI", default="http://127.0.0.1:8000/api/v1/home/figma/callback/")

OUTLOOK_CALENDAR_CLIENT_ID = env("OUTLOOK_CALENDAR_CLIENT_ID", default="")
OUTLOOK_CALENDAR_CLIENT_SECRET = env("OUTLOOK_CALENDAR_CLIENT_SECRET", default="")
OUTLOOK_CALENDAR_REDIRECT_URI = env("OUTLOOK_CALENDAR_REDIRECT_URI", default="http://localhost:8000/api/v1/home/outlook-calendar/callback/")
OUTLOOK_CALENDAR_TENANT_ID = env("OUTLOOK_CALENDAR_TENANT_ID", default="common")

OUTLOOK_MAIL_CLIENT_ID = env("OUTLOOK_MAIL_CLIENT_ID", default="")
OUTLOOK_MAIL_CLIENT_SECRET = env("OUTLOOK_MAIL_CLIENT_SECRET", default="")
OUTLOOK_MAIL_REDIRECT_URI = env("OUTLOOK_MAIL_REDIRECT_URI", default="http://localhost:8000/api/v1/home/outlook-mail/callback/")
OUTLOOK_MAIL_TENANT_ID = env("OUTLOOK_MAIL_TENANT_ID", default="common")

# Disabled until the HTTPS SMS provider and approved sender are configured.
LOGIN_SMS = {
    "enabled": env.bool("LOGIN_SMS_ENABLED", default=False),
    "pepper": env("LOGIN_SMS_PEPPER", default=""),
    "key": env("LOGIN_SMS_KEY", default=""),
    "sender": env("LOGIN_SMS_SENDER", default=""),
    "route": env("LOGIN_SMS_ROUTE", default=""),
    "template_id": env("LOGIN_SMS_TEMPLATE_ID", default="1707178100656193375"),
    "reset_template_id": env("LOGIN_SMS_RESET_TEMPLATE_ID", default=""),
    "reset_message": env("LOGIN_SMS_RESET_MESSAGE", default=""),
    "success_field": env("LOGIN_SMS_SUCCESS_FIELD", default=""),
    "success_value": env("LOGIN_SMS_SUCCESS_VALUE", default=""),
}

WORKDAY_PUSH_VAPID_PRIVATE_KEY_FILE = env("WORKDAY_PUSH_VAPID_PRIVATE_KEY_FILE", default="")
WORKDAY_PUSH_VAPID_SUBJECT = env("WORKDAY_PUSH_VAPID_SUBJECT", default="")
