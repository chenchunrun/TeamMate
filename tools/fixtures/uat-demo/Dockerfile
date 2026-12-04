# A stand-in application for delivery smoke runs. It serves two static pages and reads nothing.
# BusyBox's httpd serves them. The base is the BusyBox image itself: Alpine's
# BusyBox has no httpd applet, and the container exits at once.
FROM busybox:1.36
COPY www /www
USER 65534:65534
EXPOSE 8080
CMD ["busybox", "httpd", "-f", "-p", "8080", "-h", "/www"]
