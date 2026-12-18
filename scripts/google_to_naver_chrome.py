"""Chrome으로 google.com 에서 "네이버"를 검색한 뒤 네이버 메인으로 이동하는 스크립트.

설치:
    py -m pip install selenium

실행 (이 PC는 python 이 아니라 py 로 실행):
    py scripts/google_to_naver_chrome.py
    py scripts/google_to_naver_chrome.py --headless --no-wait

옵션:
    --headless  브라우저 창 없이 백그라운드(헤드리스)로 실행
    --no-wait   마지막 Enter 입력 대기를 건너뜀
종료 코드: 네이버 접속 성공 0, 실패 1.

Selenium 4.6+ 의 Selenium Manager 가 chromedriver 를 자동으로 받으므로
webdriver-manager 는 필요하지 않습니다. Chrome 브라우저는 미리 설치되어 있어야 합니다.
"""

import argparse
import sys
from urllib.parse import urlparse

try:
    from selenium import webdriver
    from selenium.common.exceptions import TimeoutException, WebDriverException
    from selenium.webdriver.common.by import By
    from selenium.webdriver.common.keys import Keys
    from selenium.webdriver.support import expected_conditions as EC
    from selenium.webdriver.support.ui import WebDriverWait
except ImportError:
    print("selenium 이 설치되어 있지 않습니다. 아래 명령으로 설치한 뒤 다시 실행하세요:")
    print("    py -m pip install selenium")
    sys.exit(1)

GOOGLE_URL = "https://www.google.com"
NAVER_URL = "https://www.naver.com"
SEARCH_KEYWORD = "네이버"
WAIT_TIMEOUT = 10  # 모든 대기의 최대 시간(초)
NAVER_LINK_SELECTOR = "a[href^='https://www.naver.com']"


def parse_args(argv=None):
    """명령줄 옵션을 해석합니다."""
    parser = argparse.ArgumentParser(
        description="Chrome 으로 구글에서 '네이버'를 검색해 네이버 메인으로 이동합니다."
    )
    parser.add_argument(
        "--headless",
        action="store_true",
        help="브라우저 창 없이 헤드리스 모드로 실행합니다.",
    )
    parser.add_argument(
        "--no-wait",
        action="store_true",
        dest="no_wait",
        help="마지막 Enter 입력 대기를 건너뜁니다.",
    )
    return parser.parse_args(argv)


def create_driver(headless=False):
    """Chrome WebDriver 를 만들어 반환합니다 (chromedriver 는 Selenium Manager 가 자동 처리)."""
    options = webdriver.ChromeOptions()
    if headless:
        options.add_argument("--headless=new")
        options.add_argument("--window-size=1280,900")
    else:
        options.add_argument("--start-maximized")
    options.add_experimental_option("excludeSwitches", ["enable-logging"])
    return webdriver.Chrome(options=options)


def is_naver_url(url):
    """URL 의 호스트가 naver.com 또는 그 하위 도메인인지 확인합니다."""
    if not isinstance(url, str):
        return False
    try:
        hostname = (urlparse(url).hostname or "").lower()
    except ValueError:
        return False
    return hostname == "naver.com" or hostname.endswith(".naver.com")


def is_blocked_url(url):
    """URL 이 Google 의 CAPTCHA(/sorry/) 또는 동의(consent) 페이지인지 확인합니다."""
    if not isinstance(url, str):
        return False
    try:
        parsed = urlparse(url)
        hostname = (parsed.hostname or "").lower()
    except ValueError:
        return False
    if hostname == "consent.google.com":
        return True
    return "google" in hostname.split(".") and parsed.path.startswith("/sorry/")


def is_blocked_page(driver):
    """Google 이 CAPTCHA/동의 페이지로 보냈는지(URL 기준) 확인합니다."""
    return is_blocked_url(driver.current_url)


def search_on_google(driver, wait, keyword):
    """구글 접속 후 검색창에 키워드를 입력하고 Enter 로 검색합니다. 성공하면 True."""
    driver.get(GOOGLE_URL)
    if is_blocked_page(driver):
        print("경고: Google 이 CAPTCHA/동의 페이지를 표시했습니다.")
        return False

    search_box = wait.until(EC.element_to_be_clickable((By.NAME, "q")))
    search_box.send_keys(keyword)
    search_box.send_keys(Keys.ENTER)

    # 검색 결과 페이지로 넘어갈 때까지 대기 (URL 에 search 포함 또는 sorry 페이지)
    wait.until(lambda d: "/search" in d.current_url or is_blocked_page(d))
    if is_blocked_page(driver):
        print("경고: Google 이 CAPTCHA(봇 확인) 페이지를 표시했습니다.")
        return False
    return True


def click_naver_result(driver, wait):
    """검색 결과에서 네이버 메인 링크를 찾아 클릭합니다. 성공하면 True."""
    link = wait.until(
        EC.element_to_be_clickable((By.CSS_SELECTOR, NAVER_LINK_SELECTOR))
    )
    handles_before = list(driver.window_handles)
    try:
        link.click()
    except WebDriverException:
        # 가려진 요소 등으로 일반 클릭이 실패하면 JS 클릭으로 재시도
        driver.execute_script("arguments[0].click();", link)

    # 새 탭이 열렸다면 잠시 기다렸다가 새로 생긴 탭으로 전환
    try:
        wait.until(
            lambda d: len(d.window_handles) > len(handles_before)
            or is_naver_url(d.current_url)
        )
    except TimeoutException:
        pass
    new_handles = [h for h in driver.window_handles if h not in handles_before]
    if new_handles:
        driver.switch_to.window(new_handles[0])
    return True


def go_to_naver(driver):
    """구글 검색 → 네이버 링크 클릭을 시도하고, 실패하면 네이버로 직접 이동합니다."""
    wait = WebDriverWait(driver, WAIT_TIMEOUT)
    success = False
    try:
        if search_on_google(driver, wait, SEARCH_KEYWORD):
            success = click_naver_result(driver, wait)
    except (TimeoutException, WebDriverException) as exc:
        print(f"경고: 검색 결과에서 네이버 링크를 찾지 못했습니다 ({type(exc).__name__}).")

    if not success:
        print(f"경고: 직접 {NAVER_URL} 으로 이동합니다.")
        driver.get(NAVER_URL)

    # 최종 페이지 로딩 대기 (제목이 채워질 때까지)
    try:
        wait.until(lambda d: d.title != "")
    except TimeoutException:
        pass


def main(argv=None):
    """Chrome 을 실행해 네이버 메인까지 이동한 뒤 결과를 출력합니다. 성공 0, 실패 1 반환."""
    args = parse_args(argv)
    driver = None
    try:
        driver = create_driver(headless=args.headless)
        go_to_naver(driver)

        print(f"현재 URL: {driver.current_url}")
        print(f"페이지 제목: {driver.title}")
        ok = is_naver_url(driver.current_url)
        if ok:
            print("성공: 네이버에 접속했습니다.")
        else:
            print("실패: 네이버 페이지로 이동하지 못했습니다.")

        if not args.no_wait:
            input("Enter를 누르면 브라우저를 닫습니다...")
        return 0 if ok else 1
    finally:
        if driver is not None:
            driver.quit()


if __name__ == "__main__":
    sys.exit(main())
