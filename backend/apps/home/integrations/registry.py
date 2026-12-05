from .providers import FigmaProvider, GmailProvider, GitHubProvider, GoogleCalendarProvider, MicrosoftProvider, OutlookProvider, ZoomProvider


class ProviderRegistry:
    def __init__(self):
        self._providers = {}

    def register(self, provider):
        if provider.name in self._providers:
            raise ValueError(f"OAuth provider already registered: {provider.name}")
        self._providers[provider.name] = provider

    def get(self, name):
        try:
            return self._providers[name]
        except KeyError:
            raise KeyError(f"OAuth provider is not registered: {name}") from None

    def names(self):
        return tuple(self._providers)


providers = ProviderRegistry()
providers.register(MicrosoftProvider())
providers.register(ZoomProvider())
providers.register(GoogleCalendarProvider())

providers.register(GmailProvider())
providers.register(GitHubProvider())

providers.register(FigmaProvider())
providers.register(OutlookProvider("outlook-calendar", "Calendars.ReadBasic", "https://graph.microsoft.com/v1.0/me/calendar?$select=id"))
providers.register(OutlookProvider("outlook-mail", "Mail.ReadBasic", "https://graph.microsoft.com/v1.0/me/mailFolders/inbox?$select=id"))
