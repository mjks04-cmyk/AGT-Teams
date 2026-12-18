"""Chrome 브라우저로 네이버(https://www.naver.com)를 여는 간단한 스크립트.

Chrome 실행 파일을 찾지 못하면 안내 메시지를 출력하고 기본 브라우저로 대신 엽니다.
Python 표준 라이브러리만 사용합니다.
"""

import os
import shutil
import subprocess
import webbrowser

NAVER_URL = "https://www.naver.com"


def find_chrome():
    """운영체제별로 Chrome 실행 파일 경로를 찾아 반환합니다. 없으면 None."""
    candidates = []

    if os.name == "nt":
        local_app_data = os.environ.get("LOCALAPPDATA", "")
        candidates = [
            r"C:\Program Files\Google\Chrome\Application\chrome.exe",
            r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
        ]
        if local_app_data:
            candidates.append(
                os.path.join(local_app_data, "Google", "Chrome", "Application", "chrome.exe")
            )
    elif os.uname().sysname == "Darwin":
        candidates = ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"]

    for path in candidates:
        if os.path.isfile(path):
            return path

    # macOS/Linux 등: PATH에서 실행 파일 검색
    for name in ("google-chrome", "chrome", "chromium", "chromium-browser"):
        found = shutil.which(name)
        if found:
            return found

    return None


def open_in_chrome(chrome_path, url):
    """Chrome 실행 파일로 URL을 엽니다. 성공하면 True."""
    try:
        subprocess.Popen([chrome_path, url])
        return True
    except OSError as exc:
        print(f"Chrome 실행에 실패했습니다: {exc}")
        return False


def main():
    chrome_path = find_chrome()

    if chrome_path and open_in_chrome(chrome_path, NAVER_URL):
        print(f"Chrome으로 {NAVER_URL} 을(를) 열었습니다.")
        print(f"사용한 Chrome: {chrome_path}")
        return

    print("Chrome 실행 파일을 찾지 못했습니다. 기본 브라우저로 대신 엽니다.")
    webbrowser.open(NAVER_URL)


if __name__ == "__main__":
    main()
