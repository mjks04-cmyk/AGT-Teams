# scripts.md 요약

원본: docs/scripts.md

## 한 줄 요약

`scripts/` 폴더의 네이버 접속용 브라우저 스크립트 2종의 동작 방식, 설치, 실행, 단위 테스트 및 문제 해결 방법을 안내하는 사용 설명서입니다.

## 핵심 내용

- **`open_naver_chrome.py` 동작**: Python 표준 라이브러리만 사용해 Chrome으로 `https://www.naver.com`을 열며, Chrome을 찾지 못하거나 실행에 실패하면 기본 브라우저로 대신 엽니다.
- **`google_to_naver_chrome.py` 동작**: Selenium으로 Chrome에서 `google.com`에 접속해 `"네이버"`를 검색·클릭하고 최종 호스트(`naver.com` 또는 `*.naver.com`)를 확인하며, 종료 전 Enter 입력을 기다립니다.
- **차단·실패 시 폴백 처리**: Google에서 CAPTCHA(`/sorry/`), 동의 페이지(`consent.google.com`)가 뜨거나 검색 결과에서 네이버 링크를 찾지 못하면 `https://www.naver.com`으로 직접 이동합니다.
- **준비물 및 설치**: Google Chrome과 Python 3이 필요하며, `google_to_naver_chrome.py`용 `selenium>=4.6`은 `py -m pip install -r scripts/requirements.txt`로 설치합니다(Selenium Manager가 `chromedriver`를 자동 다운로드해 `webdriver-manager`는 불필요).
- **실행 시 `py` 명령 필수**: 이 PC에서 `python`은 Microsoft Store 바로가기로 연결되어 `"Python was not found"` 오류가 발생하므로 `py scripts/open_naver_chrome.py`와 같이 `py` 명령으로 실행해야 합니다.
- **단위 테스트 안내**: `py -m unittest discover -s tests -p "test_*.py" -v` 명령으로 브라우저 실행·네트워크 접속·`input()` 대기 없이 테스트하며, `selenium` 미설치 시 `IsBlockedPageTest`, `IsNaverUrlTest`, `GoToNaverFallbackTest`가 `skipped` 처리됩니다.
