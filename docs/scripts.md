# 브라우저 스크립트 사용 설명서

`scripts/` 폴더에 있는 네이버 접속용 브라우저 스크립트의 설치, 실행, 테스트 방법을 안내합니다.

## 1. 개요

- `scripts/open_naver_chrome.py`
  - Chrome 브라우저를 찾아 `https://www.naver.com` 을 엽니다.
  - Chrome을 찾지 못하거나 실행에 실패하면 기본 브라우저로 대신 엽니다.
  - Python 표준 라이브러리만 사용하므로 별도 패키지 설치가 필요 없습니다.
- `scripts/google_to_naver_chrome.py`
  - Selenium을 사용해 Chrome으로 `google.com` 에 접속한 뒤 `"네이버"`를 검색하고 검색 결과에서 네이버 링크를 클릭합니다.
  - 최종 URL의 호스트가 `naver.com` 또는 `*.naver.com` 인지 확인해 성공 여부를 판단합니다.
  - Google에서 CAPTCHA(`/sorry/`)나 동의 페이지(`consent.google.com`)가 뜨거나 검색 결과에서 네이버 링크를 찾지 못하면 `https://www.naver.com` 으로 직접 이동합니다.
  - 작업이 끝나면 Enter 키를 누를 때까지 대기한 뒤 브라우저를 닫습니다.

## 2. 준비물

- **Google Chrome** 설치
- **Python 3** 설치
- **selenium** 패키지 (`google_to_naver_chrome.py` 실행 시에만 필요)
  - Selenium 4.6 이상에 포함된 Selenium Manager가 `chromedriver` 를 자동으로 내려받으므로 `webdriver-manager` 는 설치하지 않아도 됩니다.

## 3. 설치

`google_to_naver_chrome.py` 를 실행하려면 아래 명령으로 `selenium` 을 설치하세요. (`scripts/requirements.txt` 에는 `selenium>=4.6` 이 들어 있습니다.)

```powershell
py -m pip install -r scripts/requirements.txt
```

## 4. 실행

> **주의:** 이 PC에서는 `python` 명령이 Microsoft Store 바로가기로 연결되어 `"Python was not found"` 오류가 발생합니다. 반드시 `py` 명령을 사용하세요.

```powershell
# Chrome으로 네이버 바로 열기 (표준 라이브러리만 사용)
py scripts/open_naver_chrome.py

# Google에서 "네이버" 검색 후 이동 (selenium 필요)
py scripts/google_to_naver_chrome.py
```

## 5. 테스트

아래 명령으로 단위 테스트를 실행할 수 있습니다.

```powershell
py -m unittest discover -s tests -p "test_*.py" -v
```

- 테스트는 실제 브라우저를 열거나 네트워크에 접속하지 않으며 `input()` 대기도 수행하지 않습니다.
- `selenium` 이 설치되어 있지 않으면 `google_to_naver_chrome.py` 모듈을 불러올 수 없어 관련 테스트(`IsBlockedPageTest`, `IsNaverUrlTest`, `GoToNaverFallbackTest`)가 `skipped` 로 표시됩니다. 해당 테스트까지 모두 실행하려면 `selenium` 을 먼저 설치하세요.

## 6. 문제 해결

- **Google에서 CAPTCHA 또는 동의 페이지가 뜨는 경우**
  - `google_to_naver_chrome.py` 가 `/sorry/` 또는 `consent.google.com` 페이지로 이동한 것을 감지하면 자동으로 `https://www.naver.com` 으로 직접 이동합니다.
- **`selenium 이 설치되어 있지 않습니다.` 오류가 나는 경우**
  - 아래 명령으로 `selenium` 을 설치한 뒤 다시 실행하세요.
    ```powershell
    py -m pip install -r scripts/requirements.txt
    ```
