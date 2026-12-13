# The print system for the booth's USB printer: CUPS with Gutenprint, which drives the DNP dye-sub
# printers. The booth container prints through it (CUPS_SERVER=cups:631); nothing else can reach it.
FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends cups cups-client cups-filters printer-driver-gutenprint && rm -rf /var/lib/apt/lists/*
COPY cupsd.conf /usr/local/etc/cupsd.conf
# The settings live in the image; printer queues go to /etc/cups, which is a volume.
RUN cp /etc/cups/cups-files.conf /usr/local/etc/ && echo 'ServerRoot /etc/cups' >> /usr/local/etc/cups-files.conf
EXPOSE 631
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD lpstat -h /run/cups/cups.sock -r | grep -q 'is running'
CMD ["cupsd", "-f", "-c", "/usr/local/etc/cupsd.conf"]
