import os
import sqlite3
from flask import Flask, render_template, request, redirect, session, jsonify
from flask_session import Session
from werkzeug.security import generate_password_hash, check_password_hash

from helpers import login_required

APP_DIR = os.path.dirname(os.path.abspath(__file__))
DB_PATH = os.path.join(APP_DIR, "game.db")

app = Flask(__name__)
app.config["TEMPLATES_AUTO_RELOAD"] = True
app.config["SESSION_TYPE"] = "filesystem"
app.config["SESSION_PERMANENT"] = False
app.config["SECRET_KEY"] = "dev-secret-key"
Session(app)


def db():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


def ensure_progress(user_id):
    conn = db()
    progress = conn.execute(
        "SELECT * FROM progress WHERE user_id = ?",
        (user_id,)
    ).fetchone()

    if progress is None:
        conn.execute(
            """
            INSERT INTO progress
            (user_id, wave, score, gems, hp_max, damage, speed, crit_mult,
             has_pierce, has_heal_bonus, has_gem_bonus)
            VALUES (?, 1, 0, 0, 30, 4, 0.95, 1.5, 0, 0, 0)
            """,
            (user_id,)
        )
        conn.commit()

        progress = conn.execute(
            "SELECT * FROM progress WHERE user_id = ?",
            (user_id,)
        ).fetchone()

    conn.close()
    return progress


@app.after_request
def add_no_cache_headers(resp):
    resp.headers["Cache-Control"] = "no-cache, no-store, must-revalidate"
    resp.headers["Pragma"] = "no-cache"
    resp.headers["Expires"] = "0"
    return resp


@app.route("/")
@login_required
def index():
    progress = ensure_progress(session["user_id"])
    return render_template("index.html", progress=progress)


@app.route("/leaderboard")
@login_required
def leaderboard():
    conn = db()
    rows = conn.execute(
        """
        SELECT u.username, r.score, r.wave, r.gems, r.created_at
        FROM runs r
        JOIN users u ON u.id = r.user_id
        ORDER BY r.score DESC, r.wave DESC, r.created_at DESC
        LIMIT 10
        """
    ).fetchall()
    conn.close()
    return render_template("leaderboard.html", rows=rows)


@app.route("/register", methods=["GET", "POST"])
def register():
    if request.method == "GET":
        return render_template("register.html")

    username = request.form.get("username", "").strip()
    password = request.form.get("password", "")
    confirmation = request.form.get("confirmation", "")

    if not username or not password:
        return render_template("register.html", error="Missing username or password.")
    if password != confirmation:
        return render_template("register.html", error="Passwords do not match.")

    pw_hash = generate_password_hash(password)

    try:
        conn = db()
        cur = conn.execute(
            "INSERT INTO users (username, hash) VALUES (?, ?)",
            (username, pw_hash),
        )
        conn.commit()
        user_id = cur.lastrowid
        conn.close()
    except sqlite3.IntegrityError:
        return render_template("register.html", error="Username already taken.")

    session["user_id"] = user_id
    session["username"] = username
    return redirect("/")


@app.route("/login", methods=["GET", "POST"])
def login():
    session.clear()

    if request.method == "GET":
        return render_template("login.html")

    username = request.form.get("username", "").strip()
    password = request.form.get("password", "")

    if not username or not password:
        return render_template("login.html", error="Missing username or password.")

    conn = db()
    row = conn.execute(
        "SELECT * FROM users WHERE username = ?",
        (username,)
    ).fetchone()
    conn.close()

    if row is None or not check_password_hash(row["hash"], password):
        return render_template("login.html", error="Invalid username or password.")

    session["user_id"] = row["id"]
    session["username"] = row["username"]
    return redirect("/")


@app.route("/logout")
def logout():
    session.clear()
    return redirect("/login")


@app.route("/upgrade")
@login_required
def upgrade():
    progress = ensure_progress(session["user_id"])
    return render_template("upgrade.html", progress=progress)


@app.route("/buy-upgrade", methods=["POST"])
@login_required
def buy_upgrade():
    choice = request.form.get("choice")
    user_id = session["user_id"]

    conn = db()
    progress = conn.execute(
        "SELECT * FROM progress WHERE user_id = ?",
        (user_id,)
    ).fetchone()

    if progress is None:
        conn.close()
        return redirect("/upgrade")

    gems = progress["gems"]
    hp_max = progress["hp_max"]
    damage = progress["damage"]
    speed = progress["speed"]
    crit_mult = progress["crit_mult"]
    has_pierce = progress["has_pierce"]
    has_heal_bonus = progress["has_heal_bonus"]
    has_gem_bonus = progress["has_gem_bonus"]

    if choice == "speed":
        cost = 6 + int((speed - 0.95) * 40)
        if gems >= cost:
            gems -= cost
            speed += 0.12

    elif choice == "hp":
        cost = 8 + ((hp_max - 30) // 5)
        if gems >= cost:
            gems -= cost
            hp_max += 10

    elif choice == "damage":
        cost = 10 + max(0, damage - 4) * 3
        if gems >= cost:
            gems -= cost
            damage += 1

    elif choice == "crit":
        cost = 12 + int((crit_mult - 1.5) * 20)
        if gems >= cost:
            gems -= cost
            crit_mult += 0.25

    elif choice == "pierce":
        cost = 20
        if not has_pierce and gems >= cost:
            gems -= cost
            has_pierce = 1

    elif choice == "heal_bonus":
        cost = 18
        if not has_heal_bonus and gems >= cost:
            gems -= cost
            has_heal_bonus = 1

    elif choice == "gem_bonus":
        cost = 16
        if not has_gem_bonus and gems >= cost:
            gems -= cost
            has_gem_bonus = 1

    conn.execute(
        """
        UPDATE progress
        SET gems = ?, hp_max = ?, damage = ?, speed = ?, crit_mult = ?,
            has_pierce = ?, has_heal_bonus = ?, has_gem_bonus = ?
        WHERE user_id = ?
        """,
        (
            gems, hp_max, damage, speed, crit_mult,
            has_pierce, has_heal_bonus, has_gem_bonus, user_id
        )
    )
    conn.commit()
    conn.close()

    return redirect("/upgrade")


@app.route("/next-wave", methods=["POST"])
@login_required
def next_wave():
    user_id = session["user_id"]

    conn = db()
    progress = conn.execute(
        "SELECT * FROM progress WHERE user_id = ?",
        (user_id,)
    ).fetchone()

    if progress is not None:
        conn.execute(
            "UPDATE progress SET wave = ? WHERE user_id = ?",
            (progress["wave"] + 1, user_id)
        )
        conn.commit()

    conn.close()
    return redirect("/")


@app.route("/api/wave_complete", methods=["POST"])
@login_required
def api_wave_complete():
    data = request.get_json(silent=True) or {}

    score = int(data.get("score", 0))
    gems = int(data.get("gems", 0))
    wave = int(data.get("wave", 1))

    conn = db()
    conn.execute(
        """
        UPDATE progress
        SET score = ?, gems = ?, wave = ?
        WHERE user_id = ?
        """,
        (score, gems, wave, session["user_id"])
    )
    conn.commit()
    conn.close()

    return jsonify({"ok": True})


@app.route("/api/run_end", methods=["POST"])
@login_required
def api_run_end():
    data = request.get_json(silent=True) or {}

    score = int(data.get("score", 0))
    wave = int(data.get("wave", 0))
    gems = int(data.get("gems", 0))

    if score < 0 or wave < 0 or gems < 0:
        return jsonify({"ok": False, "error": "Invalid values."}), 400

    user_id = session["user_id"]

    conn = db()
    conn.execute(
        "INSERT INTO runs (user_id, score, wave, gems) VALUES (?, ?, ?, ?)",
        (user_id, score, wave, gems),
    )

    conn.execute(
        """
        UPDATE progress
        SET wave = 1,
            score = 0,
            gems = 0,
            hp_max = 30,
            damage = 4,
            speed = 0.95,
            crit_mult = 1.5,
            has_pierce = 0,
            has_heal_bonus = 0,
            has_gem_bonus = 0
        WHERE user_id = ?
        """,
        (user_id,)
    )

    conn.commit()
    conn.close()

    return jsonify({"ok": True})


def init_db():
    if os.path.exists(DB_PATH):
        return
    conn = sqlite3.connect(DB_PATH)
    with open(os.path.join(APP_DIR, "schema.sql"), "r", encoding="utf-8") as f:
        conn.executescript(f.read())
    conn.commit()
    conn.close()


if __name__ == "__main__":
    init_db()
    app.run(debug=True)
