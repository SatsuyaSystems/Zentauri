FROM nginx:stable-alpine@sha256:83cc137be6094da4a311e2882a048eb15d463ff06250f4c05dd611d27468bdce
RUN apk add --no-cache python3 openssl iproute2 libqrencode-tools py3-zeroconf
COPY backend.conf local.conf /etc/nginx/
COPY home/*.py /app/
LABEL io.zentauri.protected="true"
ENTRYPOINT ["python3", "-B", "-u", "/app/home.py"]
