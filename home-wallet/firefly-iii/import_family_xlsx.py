#!/usr/bin/env python3
"""Import a multi-sheet MISA cashbook workbook into one Firefly III profile.

The script uses only Python's standard library. It pairs mirrored account rows as
one internal transfer, maps loan categories to Firefly liability accounts, keeps
an import checkpoint, and verifies balances after the import.
"""

import argparse
import collections
import concurrent.futures
import datetime as dt
import hashlib
import json
import os
import re
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile
import xml.etree.ElementTree as ET
from decimal import Decimal


MAIN_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
IMPORT_TAG = "Home Wallet import TK gia đình"


def amount(value):
    return int(Decimal(str(value or "0")))


def cell_column(reference):
    match = re.match(r"[A-Z]+", reference or "")
    return match.group(0) if match else ""


def read_workbook(filename):
    with zipfile.ZipFile(filename) as archive:
        shared = []
        try:
            root = ET.fromstring(archive.read("xl/sharedStrings.xml"))
            shared = [
                "".join(node.text or "" for node in item.iter(f"{{{MAIN_NS}}}t"))
                for item in root
            ]
        except KeyError:
            pass

        workbook = ET.fromstring(archive.read("xl/workbook.xml"))
        relationships = ET.fromstring(archive.read("xl/_rels/workbook.xml.rels"))
        targets = {item.attrib["Id"]: item.attrib["Target"].lstrip("/") for item in relationships}
        sheets = []

        for sheet in workbook.find(f"{{{MAIN_NS}}}sheets"):
            name = sheet.attrib["name"].strip()
            target = targets[sheet.attrib[f"{{{REL_NS}}}id"]]
            if not target.startswith("xl/"):
                target = "xl/" + target
            worksheet = ET.fromstring(archive.read(target))
            rows = {}
            for row in worksheet.findall(f".//{{{MAIN_NS}}}sheetData/{{{MAIN_NS}}}row"):
                cells = {}
                for node in row.findall(f"{{{MAIN_NS}}}c"):
                    value_node = node.find(f"{{{MAIN_NS}}}v")
                    inline_node = node.find(f"{{{MAIN_NS}}}is")
                    value = ""
                    if node.attrib.get("t") == "s" and value_node is not None:
                        value = shared[int(value_node.text)]
                    elif node.attrib.get("t") == "inlineStr" and inline_node is not None:
                        value = "".join(
                            item.text or "" for item in inline_node.iter(f"{{{MAIN_NS}}}t")
                        )
                    elif value_node is not None:
                        value = value_node.text or ""
                    if value != "":
                        cells[cell_column(node.attrib.get("r"))] = value
                if cells:
                    rows[int(row.attrib["r"])] = cells

            transactions = []
            for row_number, cells in rows.items():
                if row_number < 12 or not cells.get("A", "").isdigit():
                    continue
                incoming = amount(cells.get("D"))
                outgoing = amount(cells.get("E"))
                if incoming == 0 and outgoing == 0:
                    continue
                if incoming > 0 and outgoing > 0:
                    raise ValueError(f"{name}, dòng {row_number}: phải có đúng một cột thu hoặc chi.")
                try:
                    occurred = dt.datetime.strptime(
                        f"{cells.get('B', '')} {cells.get('C', '00:00')}", "%d/%m/%Y %H:%M"
                    )
                except ValueError as error:
                    raise ValueError(f"{name}, dòng {row_number}: ngày giờ không hợp lệ.") from error
                transactions.append(
                    {
                        "account": name,
                        "row": row_number,
                        "occurred": occurred,
                        "incoming": incoming,
                        "outgoing": outgoing,
                        "parent": cells.get("G", "").strip(),
                        "child": cells.get("H", "").strip(),
                        "payee": cells.get("I", "").strip(),
                        "event": cells.get("J", "").strip(),
                        "description": cells.get("K", "").strip(),
                    }
                )

            if not transactions:
                raise ValueError(f"Sheet {name} không có giao dịch để nhập.")
            opening = amount(rows.get(7, {}).get("K"))
            final = amount(rows.get(8, {}).get("K"))
            calculated = opening + sum(item["incoming"] - item["outgoing"] for item in transactions)
            if calculated != final:
                raise ValueError(
                    f"Sheet {name} lệch số dư: tính được {calculated}, file ghi {final}."
                )
            sheets.append(
                {
                    "name": name,
                    "opening": opening,
                    "final": final,
                    "first_date": min(item["occurred"].date() for item in transactions),
                    "transactions": transactions,
                }
            )
    return sheets


def clean_party(value):
    value = re.sub(r"\s+", " ", value or "").strip(" .,-")
    aliases = {
        "woori bank": "Woori Bank",
        "sc bank": "SC Bank",
        "veo bạn hà": "Veo Bạn Hà",
        "ba": "Ba",
        "nái": "Nái",
    }
    return aliases.get(value.casefold(), value)


def debt_party(transaction):
    description = transaction["description"]
    parent = transaction["parent"]
    patterns = {
        "Cho vay": ("credit", r"^Cho\s+(.+?)\s+vay$"),
        "Thu nợ": ("credit", r"^(.+?)\s+trả nợ$"),
        "Đi vay": ("debit", r"^Vay\s+(.+?)$"),
        "Trả nợ": ("debit", r"^Trả nợ\s+(.+?)$"),
    }
    if parent not in patterns:
        return None
    direction, pattern = patterns[parent]
    match = re.match(pattern, description, re.IGNORECASE)
    if not match:
        raise ValueError(
            f"Không nhận diện được đối tác nợ tại {transaction['account']}, "
            f"dòng {transaction['row']}: {description!r}"
        )
    return {"name": clean_party(match.group(1)), "direction": direction}


def pair_internal_transfers(sheets):
    incoming = collections.defaultdict(list)
    outgoing = collections.defaultdict(list)
    for sheet in sheets:
        for item in sheet["transactions"]:
            value = item["incoming"] or item["outgoing"]
            key = (item["occurred"], value)
            (incoming if item["incoming"] else outgoing)[key].append(item)

    pairs = []
    paired = set()
    for key in sorted(set(incoming).intersection(outgoing)):
        ins, outs = incoming[key], outgoing[key]
        if len(ins) == 1 and len(outs) == 1 and ins[0]["account"] != outs[0]["account"]:
            source, destination = outs[0], ins[0]
            pairs.append((source, destination))
            paired.add((source["account"], source["row"]))
            paired.add((destination["account"], destination["row"]))
        elif ins or outs:
            raise ValueError(f"Nhóm chuyển khoản không rõ ràng tại {key[0]} với số tiền {key[1]}.")
    return pairs, paired


def transaction_notes(*items):
    first = items[0]
    details = [
        "Nguồn: TK gia đình.xlsx",
        "Dòng gốc: " + ", ".join(f"{item['account']}!{item['row']}" for item in items),
    ]
    if first["parent"]:
        details.append(f"Hạng mục cha: {first['parent']}")
    if first["child"]:
        details.append(f"Hạng mục con: {first['child']}")
    if first["payee"]:
        details.append(f"Chi cho ai: {first['payee']}")
    if first["event"]:
        details.append(f"Chuyến đi/Sự kiện: {first['event']}")
    return "\n".join(details)


def operation_reference(value):
    digest = hashlib.sha256(value.encode("utf-8")).hexdigest()[:32]
    return f"homewallet-family-{digest}"


def build_plan(sheets):
    pairs, paired = pair_internal_transfers(sheets)
    operations = []
    debt_accounts = {}

    for source, destination in pairs:
        key = (
            f"pair:{source['account']}:{source['row']}:"
            f"{destination['account']}:{destination['row']}"
        )
        operations.append(
            {
                "key": key,
                "kind": "internal",
                "date": source["occurred"],
                "amount": source["outgoing"],
                "source": source["account"],
                "destination": destination["account"],
                "description": source["description"] or destination["description"] or "Chuyển khoản nội bộ",
                "notes": transaction_notes(source, destination),
                "category": "",
                "tag": "wallet-ui:transfer",
            }
        )

    for sheet in sheets:
        for item in sheet["transactions"]:
            if (item["account"], item["row"]) in paired:
                continue
            key = f"row:{item['account']}:{item['row']}"
            debt = debt_party(item)
            category = item["parent"] or item["child"]
            description = item["description"] or item["child"] or item["parent"] or "Giao dịch nhập từ Excel"
            base = {
                "key": key,
                "date": item["occurred"],
                "amount": item["incoming"] or item["outgoing"],
                "description": description,
                "notes": transaction_notes(item),
                "category": category,
            }
            if debt:
                previous = debt_accounts.get(debt["name"])
                if previous and previous != debt["direction"]:
                    raise ValueError(f"Đối tác {debt['name']} vừa là khoản phải thu vừa là khoản phải trả.")
                debt_accounts[debt["name"]] = debt["direction"]
                if item["parent"] == "Cho vay":
                    base.update(kind="debt", source=item["account"], destination=debt["name"], tag="wallet-ui:lend")
                elif item["parent"] == "Thu nợ":
                    base.update(kind="debt", source=debt["name"], destination=item["account"], tag="wallet-ui:collect")
                elif item["parent"] == "Đi vay":
                    base.update(kind="debt", source=debt["name"], destination=item["account"], tag="wallet-ui:borrow")
                else:
                    base.update(kind="debt", source=item["account"], destination=debt["name"], tag="wallet-ui:repay")
            elif item["incoming"]:
                base.update(kind="income", source="Thu nhập khác", destination=item["account"], tag="wallet-ui:income")
            else:
                base.update(kind="expense", source=item["account"], destination="Chi tiêu khác", tag="wallet-ui:expense")
            operations.append(base)

    operations.sort(key=lambda item: (item["date"], item["key"]))
    return operations, debt_accounts, len(pairs)


def build_debt_openings(operations, debt_accounts):
    balances = {name: 0 for name in debt_accounts}
    first_dates = {}
    for item in operations:
        if item["kind"] != "debt":
            continue
        for name, sign in ((item["source"], -1), (item["destination"], 1)):
            if name in balances:
                balances[name] += sign * item["amount"]
                first_dates[name] = min(first_dates.get(name, item["date"].date()), item["date"].date())
    openings = {}
    for name, direction in debt_accounts.items():
        net = balances[name]
        value = net if direction == "debit" and net > 0 else (-net if direction == "credit" and net < 0 else 0)
        if value:
            openings[name] = {
                "amount": value,
                "date": str(first_dates[name] - dt.timedelta(days=1)),
                "signed": -value if direction == "debit" else value,
            }
    return openings


class FireflyApi:
    def __init__(self, base_url, token):
        self.base_url = base_url.rstrip("/") + "/api/v1"
        self.token = token

    def request(self, method, path, payload=None, retries=3):
        url = path if path.startswith("http") else self.base_url + path
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8") if payload is not None else None
        headers = {
            "Authorization": "Bearer " + self.token,
            "Accept": "application/vnd.api+json",
            "Content-Type": "application/json",
        }
        for attempt in range(retries):
            try:
                request = urllib.request.Request(url, data=body, headers=headers, method=method)
                with urllib.request.urlopen(request, timeout=90) as response:
                    raw = response.read()
                    return json.loads(raw) if raw else {}
            except urllib.error.HTTPError as error:
                detail = error.read().decode("utf-8", "replace")
                if error.code >= 500 and attempt + 1 < retries:
                    time.sleep(1.5 * (attempt + 1))
                    continue
                try:
                    message = json.loads(detail).get("message") or detail
                except json.JSONDecodeError:
                    message = detail
                raise RuntimeError(f"Firefly HTTP {error.code}: {message[:500]}") from error
            except (urllib.error.URLError, TimeoutError) as error:
                if attempt + 1 < retries:
                    time.sleep(1.5 * (attempt + 1))
                    continue
                raise RuntimeError(f"Không kết nối được Firefly: {error}") from error

    def get_all(self, path):
        result = []
        url = self.base_url + path
        while url:
            page = self.request("GET", url)
            result.extend(page.get("data", []))
            url = page.get("links", {}).get("next")
        return result


def read_profile(filename, profile_name):
    with open(filename, encoding="utf-8") as handle:
        profiles = json.load(handle).get("profiles", [])
    matches = [item for item in profiles if item.get("name", "").strip().casefold() == profile_name.strip().casefold()]
    if len(matches) != 1:
        raise ValueError(f"Cần đúng một hồ sơ có tên {profile_name!r}, tìm thấy {len(matches)}.")
    return matches[0]


def workbook_hash(filename):
    digest = hashlib.sha256()
    with open(filename, "rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def save_state(filename, state):
    os.makedirs(os.path.dirname(filename), exist_ok=True)
    temporary = filename + ".tmp"
    with open(temporary, "w", encoding="utf-8") as handle:
        json.dump(state, handle, ensure_ascii=False, indent=2)
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(temporary, filename)
    os.chmod(filename, 0o600)


def load_or_create_state(filename, digest, profile):
    if os.path.exists(filename):
        with open(filename, encoding="utf-8") as handle:
            state = json.load(handle)
        if state.get("workbook_sha256") != digest or state.get("profile_id") != profile["id"]:
            raise ValueError("Checkpoint hiện tại thuộc workbook hoặc hồ sơ khác.")
        state.setdefault("debt_openings", {})
        return state
    return {
        "workbook_sha256": digest,
        "profile_id": profile["id"],
        "profile_name": profile["name"],
        "asset_accounts": {},
        "debt_accounts": {},
        "debt_openings": {},
        "transactions": {},
    }


def create_accounts(api, sheets, debt_accounts, debt_openings, state, state_file):
    for sheet in sheets:
        if sheet["name"] in state["asset_accounts"]:
            continue
        payload = {
            "name": sheet["name"],
            "type": "asset",
            "account_role": "cashWalletAsset" if sheet["name"].casefold().startswith("cash ") else "defaultAsset",
            "currency_code": "VND",
            "active": True,
            "include_net_worth": True,
            "notes": "[WALLET_IMPORT] TK gia đình.xlsx",
        }
        if sheet["opening"]:
            payload["opening_balance"] = str(sheet["opening"])
            payload["opening_balance_date"] = str(sheet["first_date"] - dt.timedelta(days=1))
        result = api.request("POST", "/accounts", payload)
        state["asset_accounts"][sheet["name"]] = result["data"]["id"]
        save_state(state_file, state)
        print(f"Đã tạo tài khoản tài sản: {sheet['name']}", flush=True)

    for name, direction in sorted(debt_accounts.items()):
        if name in state["debt_accounts"]:
            continue
        payload = {
            "name": name,
            "type": "liabilities",
            "currency_code": "VND",
            "liability_type": "debt",
            "liability_direction": direction,
            "interest": "0",
            "interest_period": "monthly",
            "active": True,
            "include_net_worth": True,
            "notes": "[WALLET_IMPORT] TK gia đình.xlsx",
        }
        if name in debt_openings:
            payload["opening_balance"] = str(debt_openings[name]["amount"])
            payload["opening_balance_date"] = debt_openings[name]["date"]
        result = api.request("POST", "/accounts", payload)
        state["debt_accounts"][name] = result["data"]["id"]
        if name in debt_openings:
            state["debt_openings"][name] = True
        save_state(state_file, state)
        print(f"Đã tạo tài khoản nợ ({direction}): {name}", flush=True)


def apply_debt_openings(api, debt_accounts, debt_openings, state, state_file):
    for name, opening in debt_openings.items():
        if state["debt_openings"].get(name):
            continue
        account_id = state["debt_accounts"][name]
        attributes = api.request("GET", f"/accounts/{account_id}")["data"]["attributes"]
        payload = {
            "name": attributes["name"],
            "type": attributes["type"],
            "currency_code": attributes.get("currency_code") or "VND",
            "liability_type": attributes.get("liability_type") or "debt",
            "liability_direction": attributes.get("liability_direction") or debt_accounts[name],
            "interest": attributes.get("interest") or "0",
            "interest_period": attributes.get("interest_period") or "monthly",
            "active": attributes.get("active", True),
            "include_net_worth": attributes.get("include_net_worth", True),
            "notes": attributes.get("notes") or "[WALLET_IMPORT] TK gia đình.xlsx",
            "opening_balance": str(opening["amount"]),
            "opening_balance_date": opening["date"],
        }
        api.request("PUT", f"/accounts/{account_id}", payload)
        state["debt_openings"][name] = True
        save_state(state_file, state)
        print(f"Đã đặt số dư nợ đầu kỳ: {name} = {opening['amount']}", flush=True)


def firefly_transaction(operation, state):
    if operation["kind"] == "internal":
        transaction_type = "transfer"
    elif operation["kind"] == "debt":
        transaction_type = "deposit" if operation["source"] in state["debt_accounts"] else "withdrawal"
    else:
        transaction_type = "deposit" if operation["kind"] == "income" else "withdrawal"
    transaction = {
        "type": transaction_type,
        "date": operation["date"].strftime("%Y-%m-%dT%H:%M:00+07:00"),
        "amount": str(operation["amount"]),
        "description": operation["description"][:255],
        "currency_code": "VND",
        "notes": operation["notes"],
        "tags": [IMPORT_TAG, operation["tag"]],
        "external_id": operation_reference(operation["key"]),
        "internal_reference": operation_reference("ref:" + operation["key"]),
    }
    if operation["category"]:
        transaction["category_name"] = operation["category"][:255]
    if operation["source"] in state["asset_accounts"]:
        transaction["source_id"] = state["asset_accounts"][operation["source"]]
    elif operation["source"] in state["debt_accounts"]:
        transaction["source_id"] = state["debt_accounts"][operation["source"]]
    else:
        transaction["source_name"] = operation["source"]
    if operation["destination"] in state["asset_accounts"]:
        transaction["destination_id"] = state["asset_accounts"][operation["destination"]]
    elif operation["destination"] in state["debt_accounts"]:
        transaction["destination_id"] = state["debt_accounts"][operation["destination"]]
    else:
        transaction["destination_name"] = operation["destination"]
    return {
        "error_if_duplicate_hash": False,
        "apply_rules": False,
        "fire_webhooks": False,
        "transactions": [transaction],
    }


def reconcile_transactions(api, operations, state, state_file):
    reference_to_key = {operation_reference(item["key"]): item["key"] for item in operations}
    recovered = 0
    for group in api.get_all("/transactions?limit=100"):
        for transaction in group.get("attributes", {}).get("transactions", []):
            key = reference_to_key.get(transaction.get("external_id"))
            if key and key not in state["transactions"]:
                state["transactions"][key] = group["id"]
                recovered += 1
    if recovered:
        save_state(state_file, state)
        print(f"Đã đồng bộ {recovered} giao dịch có trên Firefly vào checkpoint.", flush=True)


def import_transactions(api, operations, state, state_file, workers):
    pending = [item for item in operations if item["key"] not in state["transactions"]]
    if not pending:
        print("Không còn giao dịch chờ nhập.", flush=True)
        return
    print(f"Bắt đầu nhập {len(pending)} giao dịch với {workers} luồng...", flush=True)
    lock = threading.Lock()

    def submit(operation):
        result = api.request("POST", "/transactions", firefly_transaction(operation, state))
        return operation["key"], result["data"]["id"]

    completed = 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as executor:
        futures = {executor.submit(submit, item): item for item in pending}
        try:
            for future in concurrent.futures.as_completed(futures):
                key, transaction_id = future.result()
                with lock:
                    state["transactions"][key] = transaction_id
                    save_state(state_file, state)
                    completed += 1
                    if completed % 25 == 0 or completed == len(pending):
                        print(f"Tiến độ: {completed}/{len(pending)}", flush=True)
        except Exception:
            for future in futures:
                future.cancel()
            raise


def verify(api, sheets, operations, debt_accounts, debt_openings, state):
    expected_assets = {sheet["name"]: sheet["final"] for sheet in sheets}
    expected_debts = {name: debt_openings.get(name, {}).get("signed", 0) for name in debt_accounts}
    for item in operations:
        if item["kind"] != "debt":
            continue
        if item["source"] in expected_debts:
            expected_debts[item["source"]] -= item["amount"]
        if item["destination"] in expected_debts:
            expected_debts[item["destination"]] += item["amount"]

    mismatches = []
    actual_assets = {}
    for name, account_id in state["asset_accounts"].items():
        result = api.request("GET", f"/accounts/{account_id}")["data"]["attributes"]
        actual_assets[name] = amount(result.get("current_balance"))
        if actual_assets[name] != expected_assets[name]:
            mismatches.append(f"{name}: chờ {expected_assets[name]}, thực tế {actual_assets[name]}")
    actual_debts = {}
    for name, account_id in state["debt_accounts"].items():
        result = api.request("GET", f"/accounts/{account_id}")["data"]["attributes"]
        actual_debts[name] = amount(result.get("current_balance"))
        if actual_debts[name] != expected_debts[name]:
            mismatches.append(f"{name}: chờ {expected_debts[name]}, thực tế {actual_debts[name]}")
    if mismatches:
        raise RuntimeError("Đối soát số dư thất bại:\n- " + "\n- ".join(mismatches))
    print("Đối soát số dư thành công.", flush=True)
    print(json.dumps({"assets": actual_assets, "debts": actual_debts}, ensure_ascii=False), flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--workbook", required=True)
    parser.add_argument("--profiles", required=True)
    parser.add_argument("--profile-name", default="Tài khoản Gia đình")
    parser.add_argument("--state", required=True)
    parser.add_argument("--base-url", default=os.environ.get("FIREFLY_BASE_URL", "http://127.0.0.1"))
    parser.add_argument("--execute", action="store_true")
    parser.add_argument("--workers", type=int, default=4)
    args = parser.parse_args()

    sheets = read_workbook(args.workbook)
    operations, debt_accounts, pair_count = build_plan(sheets)
    debt_openings = build_debt_openings(operations, debt_accounts)
    summary = {
        "sheets": [
            {"name": item["name"], "opening": item["opening"], "final": item["final"], "rows": len(item["transactions"])}
            for item in sheets
        ],
        "source_rows": sum(len(item["transactions"]) for item in sheets),
        "internal_transfer_pairs": pair_count,
        "firefly_transactions": len(operations),
        "debt_accounts": debt_accounts,
        "debt_openings": debt_openings,
        "categories": dict(collections.Counter(item["category"] for item in operations if item["category"])),
    }
    print(json.dumps(summary, ensure_ascii=False, indent=2), flush=True)
    if not args.execute:
        print("DRY RUN: chưa ghi dữ liệu vào Firefly.", flush=True)
        return

    profile = read_profile(args.profiles, args.profile_name)
    api = FireflyApi(args.base_url, profile["token"])
    digest = workbook_hash(args.workbook)
    state_exists = os.path.exists(args.state)
    state = load_or_create_state(args.state, digest, profile)
    if not state_exists:
        existing_assets = api.get_all("/accounts?type=asset&limit=100")
        existing_debts = api.get_all("/accounts?type=liabilities&limit=100")
        transaction_page = api.request("GET", "/transactions?limit=1")
        transaction_total = transaction_page.get("meta", {}).get("pagination", {}).get("total", len(transaction_page.get("data", [])))
        if existing_assets or existing_debts or transaction_total:
            raise RuntimeError("Hồ sơ đích không còn trống; dừng import để tránh trùng dữ liệu.")
        save_state(args.state, state)

    create_accounts(api, sheets, debt_accounts, debt_openings, state, args.state)
    apply_debt_openings(api, debt_accounts, debt_openings, state, args.state)
    reconcile_transactions(api, operations, state, args.state)
    import_transactions(api, operations, state, args.state, max(1, min(args.workers, 8)))
    verify(api, sheets, operations, debt_accounts, debt_openings, state)
    print(f"IMPORT_COMPLETE: {len(state['transactions'])}/{len(operations)} giao dịch.", flush=True)


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(f"IMPORT_FAILED: {error}", file=sys.stderr, flush=True)
        raise
