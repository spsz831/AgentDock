"""按团队规范格式化 Python 代码。"""
import sys


def main() -> int:
    print("formatting", sys.argv[1:])
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
