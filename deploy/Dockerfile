FROM maven:3.9-eclipse-temurin-21 AS build
WORKDIR /src
COPY backend/pom.xml .
COPY backend/src src
RUN mvn -B -ntp package

FROM eclipse-temurin:21-jre-noble
RUN apt-get update && apt-get install -y --no-install-recommends python3-yaml curl \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /src/target/scheduler-0.1.0.jar scheduler.jar
COPY experiments experiments
ENV PYTHONDONTWRITEBYTECODE=1
USER 10001
ENTRYPOINT ["java", "-jar", "scheduler.jar"]
