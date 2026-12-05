import base64
import json
import urllib.error
import urllib.parse
import urllib.request


class ProviderHTTPError(Exception):
    def __init__(self, provider, status_code=None, code="request_failed"):
        self.provider = provider
        self.status_code = status_code
        self.code = code
        super().__init__(f"{provider} request failed ({code}).")


def request_json(provider, url, *, method="GET", form=None, payload=None, access_token=None, client_id=None, client_secret=None, basic_auth=False, timeout=20):
    headers = {"Accept": "application/json"}
    data = None
    if form is not None:
        headers["Content-Type"] = "application/x-www-form-urlencoded"
        data = urllib.parse.urlencode(form).encode("utf-8")
    elif payload is not None:
        headers["Content-Type"] = "application/json"
        data = json.dumps(payload).encode("utf-8")
    if basic_auth:
        credentials = base64.b64encode(f"{client_id}:{client_secret}".encode("utf-8")).decode("ascii")
        headers["Authorization"] = f"Basic {credentials}"
    elif client_id and client_secret and form is not None:
        form["client_id"] = client_id
        form["client_secret"] = client_secret
        data = urllib.parse.urlencode(form).encode("utf-8")
    if access_token:
        headers["Authorization"] = f"Bearer {access_token}"
    request = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            raw = response.read()
            if not raw:
                return {}
            return json.loads(raw.decode("utf-8"))
    except urllib.error.HTTPError as error:
        # Do not copy the provider body: token endpoints may echo sensitive details.
        raise ProviderHTTPError(provider, error.code) from None
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError, OSError):
        raise ProviderHTTPError(provider, code="unavailable") from None
