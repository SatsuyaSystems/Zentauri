"""Offline delivery checks. Replace HTTPS and SMTP transports, never contact real channels."""
import json
import unittest
from unittest.mock import patch

import connectors


class Connectors(unittest.TestCase):
    def test_discord_without_mentions(self):
        with patch.object(connectors, "request") as post:
            connectors.send("discord", {"webhook": "https://discord.com/api/webhooks/0/example"}, "@everyone")
            self.assertEqual(post.call_args.kwargs["data"], {"content": "@everyone", "allowed_mentions":{"parse":[]}})

    def test_telegram_rejection_and_request(self):
        with patch.object(connectors, "request", return_value={"ok":False}) as post:
            with self.assertRaises(ValueError):
                connectors.send("telegram", {"token":"42:test","chat":"7"},"Test")
            self.assertEqual(post.call_args.args[0],"https://api.telegram.org/bot42:test/sendMessage")
            self.assertEqual(post.call_args.kwargs["data"], {"chat_id":"7","text":"Test"})

    def test_gotify_and_ntfy_json_delivery(self):
        base = "https://alerts.example.org/"
        with patch.object(connectors, "request") as post:
            connectors.send("gotify", {"endpoint": base, "token": "fixture"}, "Example")
            post.assert_called_with(base + "message", {"X-Gotify-Key": "fixture"},
                                    {"title": "Zentauri", "message": "Example", "priority": 5})
            for token in ("", "fixture"):
                connectors.send("ntfy", {"endpoint": base, "token": token, "topic": "alerts"}, "Example")
                post.assert_called_with(base, {"Authorization": "Bearer " + token} if token else {},
                                        {"topic": "alerts", "title": "Zentauri", "message": "Example"})

    def test_encrypted_mail(self):
        for port in ("465","587"):
            mail = "SMTP_SSL" if port=="465" else "SMTP"
            with patch.object(connectors.smtplib, mail) as client:
                connectors.send("email", {"host":"smtp.example.test","port":port,"sender":"a@example.test",
                                          "recipient":"b@example.test","user":"sender","password":"fixture"},"Alert")
                c=client.return_value.__enter__.return_value
                self.assertEqual(c.starttls.called,port=="587")
                c.login.assert_called_once_with("sender","fixture")
                self.assertEqual(c.send_message.call_args.args[0].get_content().strip(),"Alert")

    def test_docker_hub(self):
        page = (b'{"tags":["v3","v1"]}', {"Link": '<https://other.invalid/>; rel="next"'})
        with patch.object(connectors,"auth",return_value={"Authorization":"Basic fixture"}) as credentials, \
             patch.object(connectors,"request",return_value={"token":"fixture"}) as token, \
             patch.object(connectors,"registry_request",return_value=page) as remote, \
             patch.object(connectors.web,"build_opener",side_effect=AssertionError("Offline test")):
            result = connectors.browse({"host":"docker.io","repo":"nginx"})
            # Preserve the registry order so the cursor uses the last remote tag.
            self.assertEqual(result, {"items":["v3","v1"],"next":"v1"})
            credentials.assert_called_once_with("docker.io")
            token.assert_called_once_with(
                "https://auth.docker.io/token?service=registry.docker.io&scope=repository%3Alibrary%2Fnginx%3Apull",
                {"Authorization":"Basic fixture"})
            remote.assert_called_once_with("https://registry-1.docker.io/v2/library/nginx/tags/list?n=100",
                                           {"Authorization":"Bearer fixture"})

    def test_channel_isolation(self):
        feeds={"channels":{"discord":{},"email":{},"telegram":{}},"message":"demo"}
        with patch.object(connectors.json,"load",return_value=feeds),patch.object(connectors.sys,"argv",["test","notify"]),patch.object(connectors,"send",side_effect=[Exception("private"),None,None]) as send,patch("builtins.print") as output:
            connectors.main()
            self.assertEqual(send.call_count,3)
            self.assertEqual(json.loads(output.call_args.args[0]),{"failed":["discord"]})


if __name__=="__main__":
    unittest.main()
