"""scripts/ 브라우저 스크립트의 순수 함수 단위 테스트.

브라우저/네트워크를 사용하지 않습니다. 실행:
    py -m unittest discover -s tests -p "test_*.py" -v
"""

import importlib.util
import ntpath
import types
import unittest
from pathlib import Path
from unittest import mock

SCRIPTS_DIR = Path(__file__).resolve().parent.parent / "scripts"


def load_script(filename, module_name):
    """sys.path/sys.modules 를 건드리지 않고 파일 경로에서 모듈을 로드합니다."""
    spec = importlib.util.spec_from_file_location(module_name, SCRIPTS_DIR / filename)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def make_fake_os(name, environ=None, isfile=None, sysname="Linux"):
    """모듈의 `os` 이름만 대체할 가짜 os (전역 os 는 건드리지 않음)."""
    return types.SimpleNamespace(
        name=name,
        environ=dict(environ or {}),
        path=types.SimpleNamespace(
            isfile=isfile or (lambda p: False),
            join=ntpath.join if name == "nt" else __import__("posixpath").join,
        ),
        uname=lambda: types.SimpleNamespace(sysname=sysname),
    )


PROGRAM_FILES = r"C:\Program Files\Google\Chrome\Application\chrome.exe"
LOCAL_APP_DATA = r"C:\Users\tester\AppData\Local"
LOCAL_CHROME = ntpath.join(
    LOCAL_APP_DATA, "Google", "Chrome", "Application", "chrome.exe"
)


class FindChromeTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.mod = load_script("open_naver_chrome.py", "_t_open_naver_chrome")

    def _run(self, fake_os, which=lambda name: None):
        fake_shutil = types.SimpleNamespace(which=which)
        with mock.patch.object(self.mod, "os", fake_os), mock.patch.object(
            self.mod, "shutil", fake_shutil
        ):
            return self.mod.find_chrome()

    def test_windows_program_files(self):
        fake_os = make_fake_os("nt", isfile=lambda p: p == PROGRAM_FILES)
        self.assertEqual(self._run(fake_os), PROGRAM_FILES)

    def test_windows_localappdata_only(self):
        fake_os = make_fake_os(
            "nt",
            environ={"LOCALAPPDATA": LOCAL_APP_DATA},
            isfile=lambda p: p == LOCAL_CHROME,
        )
        self.assertEqual(self._run(fake_os), LOCAL_CHROME)

    def test_which_fallback(self):
        fake_os = make_fake_os("nt")  # isfile 모두 False
        which = lambda name: "/usr/bin/google-chrome" if name == "google-chrome" else None
        self.assertEqual(self._run(fake_os, which), "/usr/bin/google-chrome")

    def test_nothing_found_returns_none(self):
        self.assertIsNone(self._run(make_fake_os("nt")))

    def test_macos_branch(self):
        mac = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
        fake_os = make_fake_os("posix", isfile=lambda p: p == mac, sysname="Darwin")
        self.assertEqual(self._run(fake_os), mac)

    def test_linux_nothing_found_returns_none(self):
        self.assertIsNone(self._run(make_fake_os("posix", sysname="Linux")))


class OpenInChromeTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.mod = load_script("open_naver_chrome.py", "_t_open_naver_chrome2")

    def test_success_returns_true(self):
        with mock.patch.object(self.mod.subprocess, "Popen") as popen:
            self.assertTrue(self.mod.open_in_chrome("chrome.exe", "https://x"))
            popen.assert_called_once_with(["chrome.exe", "https://x"])

    def test_oserror_returns_false(self):
        with mock.patch.object(
            self.mod.subprocess, "Popen", side_effect=OSError("boom")
        ), mock.patch("builtins.print"):
            self.assertFalse(self.mod.open_in_chrome("chrome.exe", "https://x"))


def _load_google_module():
    """selenium 이 없으면 (None, 사유) 반환. 로드 중 SystemExit 도 skip 처리."""
    if importlib.util.find_spec("selenium") is None:
        return None, "selenium 이 설치되어 있지 않음"
    try:
        return load_script("google_to_naver_chrome.py", "_t_google_to_naver"), ""
    except (SystemExit, Exception) as exc:  # noqa: BLE001
        return None, f"모듈 로드 실패: {exc!r}"


_GOOGLE_MOD, _GOOGLE_SKIP_REASON = _load_google_module()


@unittest.skipIf(_GOOGLE_MOD is None, _GOOGLE_SKIP_REASON)
class IsBlockedPageTest(unittest.TestCase):
    def _blocked(self, url):
        return _GOOGLE_MOD.is_blocked_page(types.SimpleNamespace(current_url=url))

    def test_sorry_page_blocked(self):
        self.assertTrue(
            self._blocked("https://www.google.com/sorry/index?continue=https://www.google.com/search")
        )

    def test_consent_page_blocked(self):
        self.assertTrue(self._blocked("https://consent.google.com/ml?continue=x"))

    def test_search_page_not_blocked(self):
        self.assertFalse(self._blocked("https://www.google.com/search?q=네이버"))

    def test_naver_not_blocked(self):
        self.assertFalse(self._blocked("https://www.naver.com/"))

    def test_google_country_domain_sorry_blocked(self):
        self.assertTrue(self._blocked("https://www.google.co.kr/sorry/index"))

    def test_naver_sorry_path_not_blocked(self):
        self.assertFalse(self._blocked("https://www.naver.com/sorry/x"))

    def test_google_query_sorry_not_blocked(self):
        self.assertFalse(self._blocked("https://www.google.com/search?q=sorry"))


@unittest.skipIf(_GOOGLE_MOD is None, _GOOGLE_SKIP_REASON)
class IsNaverUrlTest(unittest.TestCase):
    def test_true_cases(self):
        for url in ("https://www.naver.com/", "https://m.naver.com/", "https://naver.com"):
            with self.subTest(url=url):
                self.assertTrue(_GOOGLE_MOD.is_naver_url(url))

    def test_false_cases(self):
        for url in (
            "https://www.google.com/search?q=naver.com",
            "https://notnaver.com/",
            "https://naver.com.evil.example/",
            "",
            None,
        ):
            with self.subTest(url=url):
                self.assertFalse(_GOOGLE_MOD.is_naver_url(url))


class OpenNaverMainTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.mod = load_script("open_naver_chrome.py", "_t_open_naver_chrome_main")

    def _run_main(self, chrome_path, opened):
        """main() 실행. 반환: (open_in_chrome mock, webbrowser mock)."""
        fake_webbrowser = mock.MagicMock()
        with mock.patch.object(
            self.mod, "find_chrome", return_value=chrome_path
        ), mock.patch.object(
            self.mod, "open_in_chrome", return_value=opened
        ) as open_chrome, mock.patch.object(
            self.mod, "webbrowser", fake_webbrowser
        ), mock.patch("builtins.print"):
            self.mod.main()
        return open_chrome, fake_webbrowser

    def test_no_chrome_falls_back_to_webbrowser(self):
        open_chrome, wb = self._run_main(None, True)
        open_chrome.assert_not_called()
        wb.open.assert_called_once_with(self.mod.NAVER_URL)

    def test_chrome_launch_failure_falls_back_to_webbrowser(self):
        open_chrome, wb = self._run_main("chrome.exe", False)
        open_chrome.assert_called_once_with("chrome.exe", self.mod.NAVER_URL)
        wb.open.assert_called_once_with(self.mod.NAVER_URL)

    def test_chrome_success_does_not_use_webbrowser(self):
        open_chrome, wb = self._run_main("chrome.exe", True)
        open_chrome.assert_called_once_with("chrome.exe", self.mod.NAVER_URL)
        wb.open.assert_not_called()


@unittest.skipIf(_GOOGLE_MOD is None, _GOOGLE_SKIP_REASON)
class GoToNaverFallbackTest(unittest.TestCase):
    def _driver(self):
        driver = mock.MagicMock()
        driver.window_handles = ["h1"]
        driver.title = "NAVER"
        driver.current_url = "https://www.naver.com/"
        return driver

    def _run(self, driver, search_kwargs, click_return=True):
        with mock.patch.object(
            _GOOGLE_MOD, "WebDriverWait"
        ), mock.patch.object(
            _GOOGLE_MOD, "search_on_google", **search_kwargs
        ) as search, mock.patch.object(
            _GOOGLE_MOD, "click_naver_result", return_value=click_return
        ) as click, mock.patch("builtins.print"):
            _GOOGLE_MOD.go_to_naver(driver)
        return search, click

    def test_search_false_goes_directly_to_naver(self):
        driver = self._driver()
        _search, click = self._run(driver, {"return_value": False})
        click.assert_not_called()
        driver.get.assert_called_once_with(_GOOGLE_MOD.NAVER_URL)

    def test_search_timeout_goes_directly_to_naver(self):
        driver = self._driver()
        _search, click = self._run(
            driver, {"side_effect": _GOOGLE_MOD.TimeoutException()}
        )
        click.assert_not_called()
        driver.get.assert_called_once_with(_GOOGLE_MOD.NAVER_URL)

    def test_click_success_does_not_navigate_directly(self):
        driver = self._driver()
        _search, click = self._run(driver, {"return_value": True}, click_return=True)
        click.assert_called_once()
        driver.get.assert_not_called()


@unittest.skipIf(_GOOGLE_MOD is None, _GOOGLE_SKIP_REASON)
class ParseArgsTest(unittest.TestCase):
    def test_defaults(self):
        args = _GOOGLE_MOD.parse_args([])
        self.assertFalse(args.headless)
        self.assertFalse(args.no_wait)

    def test_both_flags(self):
        args = _GOOGLE_MOD.parse_args(["--headless", "--no-wait"])
        self.assertTrue(args.headless)
        self.assertTrue(args.no_wait)

    def test_headless_only(self):
        args = _GOOGLE_MOD.parse_args(["--headless"])
        self.assertTrue(args.headless)
        self.assertFalse(args.no_wait)


@unittest.skipIf(_GOOGLE_MOD is None, _GOOGLE_SKIP_REASON)
class MainExitCodeTest(unittest.TestCase):
    def _run(self, argv, url):
        driver = mock.MagicMock()
        driver.current_url = url
        driver.title = "NAVER"
        with mock.patch.object(
            _GOOGLE_MOD, "create_driver", return_value=driver
        ) as create, mock.patch.object(
            _GOOGLE_MOD, "go_to_naver"
        ), mock.patch("builtins.print"), mock.patch(
            "builtins.input"
        ) as fake_input:
            code = _GOOGLE_MOD.main(argv)
        return code, driver, fake_input, create

    def test_success_no_wait_returns_zero(self):
        code, driver, fake_input, _create = self._run(
            ["--no-wait"], "https://www.naver.com/"
        )
        self.assertEqual(code, 0)
        fake_input.assert_not_called()
        driver.quit.assert_called_once()

    def test_failure_returns_one(self):
        code, driver, _input, _create = self._run(
            ["--no-wait"], "https://www.google.com/search?q=naver.com"
        )
        self.assertEqual(code, 1)
        driver.quit.assert_called_once()

    def test_default_waits_for_enter(self):
        code, driver, fake_input, create = self._run([], "https://www.naver.com/")
        self.assertEqual(code, 0)
        fake_input.assert_called_once()
        create.assert_called_once_with(headless=False)
        driver.quit.assert_called_once()

    def test_headless_passed_to_create_driver(self):
        _code, _driver, _input, create = self._run(
            ["--headless", "--no-wait"], "https://www.naver.com/"
        )
        create.assert_called_once_with(headless=True)


if __name__ == "__main__":
    unittest.main()
