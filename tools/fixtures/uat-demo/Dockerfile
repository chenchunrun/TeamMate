# A stand-in application for delivery smoke runs. It serves two static pages and reads nothing.
# The same server the repository's e2e runner image uses, on a base small enough to be at hand.
FROM alpine:3.20
COPY www /www
USER 65534:65534
EXPOSE 8080
CMD ["busybox", "httpd", "-f", "-p", "8080", "-h", "/www"]
